"""Runtime configuration stored in the database, so changes apply without redeployment (NFR-12)."""

from dataclasses import dataclass
from datetime import time
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import RiskRule, SystemSetting
from app.domain.business_hours import WorkingHours
from app.domain.risk_engine import RuleConfig

DEFAULT_SETTINGS: dict[str, Any] = {
    "threshold_sms": 40,
    "threshold_exception": 70,
    "tm01_minutes": 30,
    "tm02_minutes": 120,
    "tm03_work_hours": 4,
    "working_hours": {"days": [0, 1, 2, 3, 4], "start": "08:00", "end": "17:00"},
    "blacklist": {"emails": [], "phones": []},
}

DEFAULT_RULES: tuple[RuleConfig, ...] = (
    RuleConfig("R1", "Nový zákazník bez dokončené objednávky", 20),
    RuleConfig("R2a", "Hodnota objednávky 2 500–5 000 Kč", 15, {"min": "2500.00", "max": "5000.00"}),
    RuleConfig("R2b", "Hodnota objednávky nad 5 000 Kč", 30, {"above": "5000.00"}),
    RuleConfig("R3", "Platba na dobírku", 10),
    RuleConfig("R4", "Nepřevzatá dobírka za posledních 12 měsíců (za každou)", 35),
    RuleConfig("R5", "Rozdílná fakturační a doručovací adresa", 10),
    RuleConfig(
        "R6",
        "Jednorázová e-mailová adresa",
        25,
        {"domains": ["tempmail.com", "mailinator.com", "10minutemail.com", "guerrillamail.com"]},
    ),
    RuleConfig("R7", "Zákazník na blacklistu", 100),
)


@dataclass(frozen=True)
class RuntimeConfig:
    threshold_sms: int
    threshold_exception: int
    tm01_minutes: int
    tm02_minutes: int
    tm03_work_hours: float
    working_hours: WorkingHours
    blacklist_emails: frozenset[str]
    blacklist_phones: frozenset[str]
    rules_version: int


def parse_working_hours(value: dict[str, Any]) -> WorkingHours:
    return WorkingHours(
        days=frozenset(value["days"]),
        start=time.fromisoformat(value["start"]),
        end=time.fromisoformat(value["end"]),
    )


async def load_config(session: AsyncSession) -> RuntimeConfig:
    rows = list(await session.scalars(select(SystemSetting).execution_options(populate_existing=True)))
    values = DEFAULT_SETTINGS | {row.key: row.value for row in rows}
    return RuntimeConfig(
        threshold_sms=values["threshold_sms"],
        threshold_exception=values["threshold_exception"],
        tm01_minutes=values["tm01_minutes"],
        tm02_minutes=values["tm02_minutes"],
        tm03_work_hours=values["tm03_work_hours"],
        working_hours=parse_working_hours(values["working_hours"]),
        blacklist_emails=frozenset(email.casefold() for email in values["blacklist"]["emails"]),
        blacklist_phones=frozenset(values["blacklist"]["phones"]),
        rules_version=max((row.rules_version for row in rows), default=1),
    )


async def load_rules(session: AsyncSession) -> list[RuleConfig]:
    rows = await session.scalars(
        select(RiskRule).order_by(RiskRule.code).execution_options(populate_existing=True)
    )
    return [RuleConfig(r.code, r.description, r.points, r.parameter, r.is_active) for r in rows]
