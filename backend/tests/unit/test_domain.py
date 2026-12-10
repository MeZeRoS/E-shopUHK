import logging
from datetime import UTC, datetime
from decimal import Decimal

import pytest

from app.clock import PRAGUE
from app.db.repositories.runtime_config import DEFAULT_RULES
from app.domain.business_hours import WorkingHours
from app.domain.enums import OrderStatus, PaymentMethod, RoutingPath
from app.domain.exceptions import InvalidOrderStateTransitionError
from app.domain.risk_engine import RiskInput, RiskScoringEngine, route
from app.domain.state_machine import TERMINAL_STATES, TRANSITIONS, OrderStateMachine
from app.logging import mask_cod_token, redact
from app.presenters.formatting import format_czk
from scripts.seed_dev_data import catalogue, ean13

S = OrderStatus

# Written out independently of the implementation, from the spec's state diagram.
EXPECTED = {
    (S.NOVA, S.REZERVOVANA),
    (S.NOVA, S.ZRUSENA),
    (S.REZERVOVANA, S.CEKA_NA_PLATBU),
    (S.REZERVOVANA, S.HODNOCENA),
    (S.CEKA_NA_PLATBU, S.HODNOCENA),
    (S.CEKA_NA_PLATBU, S.VYJIMKA),
    (S.CEKA_NA_PLATBU, S.ZRUSENA),
    (S.HODNOCENA, S.SCHVALENA_K_PRIPRAVE),
    (S.HODNOCENA, S.CEKA_NA_OVERENI_COD),
    (S.HODNOCENA, S.VYJIMKA),
    (S.CEKA_NA_OVERENI_COD, S.SCHVALENA_K_PRIPRAVE),
    (S.CEKA_NA_OVERENI_COD, S.ZRUSENA),
    (S.VYJIMKA, S.SCHVALENA_K_PRIPRAVE),
    (S.VYJIMKA, S.ZRUSENA),
    (S.VYJIMKA, S.V_PRIPRAVE),
    (S.SCHVALENA_K_PRIPRAVE, S.V_PRIPRAVE),
    (S.V_PRIPRAVE, S.VYJIMKA),
    (S.V_PRIPRAVE, S.VYCHYSTANO),
    (S.VYCHYSTANO, S.PRIPRAVENA),
    (S.PRIPRAVENA, S.PREDANA_DOPRAVCI),
    (S.PREDANA_DOPRAVCI, S.DORUCENA),
    (S.PREDANA_DOPRAVCI, S.VRACENA),
    (S.VRACENA, S.NEDORUCENA),
}


@pytest.mark.parametrize("current", list(S))
@pytest.mark.parametrize("target", list(S))
def test_every_transition_pair(current: S, target: S):
    if (current, target) in EXPECTED:
        OrderStateMachine.ensure(current, target)
    else:
        with pytest.raises(InvalidOrderStateTransitionError):
            OrderStateMachine.ensure(current, target)


def test_fifteen_states_and_terminals():
    assert len(TRANSITIONS) == len(S) == 15
    assert {S.DORUCENA, S.NEDORUCENA, S.ZRUSENA} == TERMINAL_STATES


ADDRESS = {"street": "Hlavní 1", "city": "Praha", "postal_code": "11000", "country": "CZ"}


def score(**changes):
    data = {
        "completed_orders_count": 1,
        "unclaimed_cod_12m_count": 0,
        "total_amount": Decimal("1000"),
        "payment_method": PaymentMethod.ONLINE,
        "shipping_address": ADDRESS,
        "billing_address": ADDRESS,
        "email": "jan@example.cz",
        "is_blacklisted": False,
    } | changes
    result = RiskScoringEngine(DEFAULT_RULES).evaluate(RiskInput(**data))
    return result.score, [rule.code for rule in result.applied_rules]


def test_ac_08_1_new_cod_customer():
    assert score(
        completed_orders_count=0, payment_method=PaymentMethod.DOBIRKA, total_amount=Decimal("3200")
    ) == (45, ["R1", "R2a", "R3"])


@pytest.mark.parametrize(
    ("amount", "expected"),
    [
        ("2499.99", (0, [])),
        ("2500.00", (15, ["R2a"])),
        ("5000.00", (15, ["R2a"])),
        ("5000.01", (30, ["R2b"])),
    ],
)
def test_r2_boundaries_are_exclusive_of_each_other(amount, expected):
    assert score(total_amount=Decimal(amount)) == expected


def test_remaining_rules_and_cap():
    assert score(unclaimed_cod_12m_count=2) == (70, ["R4"])
    assert score(unclaimed_cod_12m_count=5)[0] == 100
    assert score(billing_address=ADDRESS | {"city": "Brno"}) == (10, ["R5"])
    assert score(billing_address=ADDRESS | {"street": " hlavní  1", "postal_code": "110 00"}) == (0, [])
    assert score(email="x@Mailinator.com") == (25, ["R6"])
    assert score(email="x@notmailinator.com") == (0, [])
    assert score(is_blacklisted=True) == (100, ["R7"])


@pytest.mark.parametrize(
    ("points", "method", "path"),
    [
        (39, PaymentMethod.DOBIRKA, RoutingPath.STP),
        (40, PaymentMethod.DOBIRKA, RoutingPath.SMS),
        (55, PaymentMethod.DOBIRKA, RoutingPath.SMS),
        (69, PaymentMethod.DOBIRKA, RoutingPath.SMS),
        (55, PaymentMethod.ONLINE, RoutingPath.STP),
        (70, PaymentMethod.ONLINE, RoutingPath.VYJIMKA),
        (70, PaymentMethod.DOBIRKA, RoutingPath.VYJIMKA),
    ],
)
def test_ac_09_routing(points, method, path):
    assert route(points, method, 40, 70) is path


@pytest.mark.parametrize(
    ("start", "end"),
    [
        (datetime(2026, 12, 9, 9, 0), datetime(2026, 12, 9, 13, 0)),
        (datetime(2026, 12, 9, 15, 0), datetime(2026, 12, 10, 10, 0)),
        (datetime(2026, 12, 11, 16, 0), datetime(2026, 12, 14, 11, 0)),
        (datetime(2026, 12, 12, 12, 0), datetime(2026, 12, 14, 12, 0)),
        (datetime(2026, 12, 9, 5, 0), datetime(2026, 12, 9, 12, 0)),
        # Across the switch to summer time on Sunday 29 March 2026.
        (datetime(2026, 3, 27, 15, 0), datetime(2026, 3, 30, 10, 0)),
    ],
)
def test_four_working_hours(start, end):
    due = WorkingHours().add(start.replace(tzinfo=PRAGUE), 4)
    assert due == end.replace(tzinfo=PRAGUE).astimezone(UTC)


def test_czk_format():
    assert format_czk(Decimal("1234.5")).replace(" ", " ") == "1 234,50 Kč"
    assert format_czk(Decimal("1234567.89")).replace(" ", " ") == "1 234 567,89 Kč"


def test_seeded_eans_are_valid():
    assert ean13(1) == "8590000000015"
    codes = [ean13(n) for n in range(1, len(catalogue()) + 1)]
    for code in codes:
        assert len(code) == 13
        assert sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(code)) % 10 == 0
    assert len(set(codes)) == len(codes)


def test_logs_are_redacted():
    event = redact(None, "", {"event": "x", "customer": {"email": "a@b.cz", "id": 1}, "api_key": "k"})
    assert event == {"event": "x", "customer": {"email": "[redacted]", "id": 1}, "api_key": "[redacted]"}


def test_access_log_hides_cod_tokens():
    args = ("127.0.0.1:1", "GET", "/api/cod/confirm/s3cret_Token-1", "1.1", 200)
    record = logging.LogRecord("uvicorn.access", 20, "", 0, '%s - "%s %s HTTP/%s" %d', args, None)
    assert mask_cod_token(record)
    assert record.getMessage() == '127.0.0.1:1 - "GET /api/cod/confirm/[redacted] HTTP/1.1" 200'
