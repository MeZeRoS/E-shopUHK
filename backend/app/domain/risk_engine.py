"""Pure R1-R7 risk calculation with an explainable breakdown (FR-08..FR-11)."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from app.domain.enums import PaymentMethod, RoutingPath

MAX_SCORE = 100


@dataclass(frozen=True)
class RuleConfig:
    code: str
    description: str
    points: int
    parameter: Mapping[str, Any] | None = None
    is_active: bool = True


@dataclass(frozen=True)
class RiskInput:
    completed_orders_count: int
    unclaimed_cod_12m_count: int
    total_amount: Decimal
    payment_method: PaymentMethod
    shipping_address: Mapping[str, str]
    billing_address: Mapping[str, str]
    email: str
    is_blacklisted: bool


@dataclass(frozen=True)
class AppliedRule:
    code: str
    description: str
    points: int


@dataclass(frozen=True)
class RiskResult:
    score: int
    applied_rules: tuple[AppliedRule, ...]


def normalize_address(address: Mapping[str, str]) -> tuple[str, ...]:
    def clean(value: str) -> str:
        return " ".join(value.casefold().split())

    return (
        clean(address["street"]),
        clean(address["city"]),
        "".join(address["postal_code"].split()),
        clean(address["country"]),
    )


def _is_disposable(email: str, domains: Sequence[str]) -> bool:
    domain = email.rsplit("@", 1)[-1].casefold()
    return any(domain == d.casefold() or domain.endswith("." + d.casefold()) for d in domains)


def _param(rule: RuleConfig, key: str) -> Any:  # noqa: ANN401 - JSON value
    if rule.parameter is None or key not in rule.parameter:
        raise ValueError(f"Rule {rule.code} is missing parameter '{key}'")
    return rule.parameter[key]


def _amount(rule: RuleConfig, key: str) -> Decimal:
    return Decimal(str(_param(rule, key)))


class RiskScoringEngine:
    def __init__(self, rules: Sequence[RuleConfig]) -> None:
        self._rules = {rule.code: rule for rule in rules if rule.is_active}

    def evaluate(self, data: RiskInput) -> RiskResult:
        applied: list[AppliedRule] = []

        def apply(rule: RuleConfig, points: int) -> None:
            applied.append(AppliedRule(rule.code, rule.description, points))

        if (rule := self._rules.get("R1")) and data.completed_orders_count == 0:
            apply(rule, rule.points)

        # R2b replaces R2a, they never add up.
        if (rule := self._rules.get("R2b")) and data.total_amount > _amount(rule, "above"):
            apply(rule, rule.points)
        elif (rule := self._rules.get("R2a")) and (
            _amount(rule, "min") <= data.total_amount <= _amount(rule, "max")
        ):
            apply(rule, rule.points)

        if (rule := self._rules.get("R3")) and data.payment_method is PaymentMethod.DOBIRKA:
            apply(rule, rule.points)
        if (rule := self._rules.get("R4")) and data.unclaimed_cod_12m_count > 0:
            apply(rule, rule.points * data.unclaimed_cod_12m_count)
        if (rule := self._rules.get("R5")) and (
            normalize_address(data.shipping_address) != normalize_address(data.billing_address)
        ):
            apply(rule, rule.points)
        if (rule := self._rules.get("R6")) and _is_disposable(data.email, _param(rule, "domains")):
            apply(rule, rule.points)

        score = min(MAX_SCORE, sum(item.points for item in applied))
        if (rule := self._rules.get("R7")) and data.is_blacklisted:
            apply(rule, MAX_SCORE)
            score = MAX_SCORE
        return RiskResult(score, tuple(applied))


def route(score: int, method: PaymentMethod, threshold_sms: int, threshold_exception: int) -> RoutingPath:
    """G03: SMS verification applies strictly to COD orders."""
    if score >= threshold_exception:
        return RoutingPath.VYJIMKA
    if method is PaymentMethod.DOBIRKA and score >= threshold_sms:
        return RoutingPath.SMS
    return RoutingPath.STP
