"""Live configuration with audited changes (FR-10, NFR-12)."""

from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Json, RiskRule, SystemSetting
from app.db.repositories import audit
from app.db.repositories.audit import Actor
from app.db.repositories.runtime_config import DEFAULT_SETTINGS
from app.domain.exceptions import ConflictError, NotFoundError, ValidationFailedError


def _clean_parameter(code: str, parameter: Json | None) -> Json | None:
    keys = {"R2a": {"min", "max"}, "R2b": {"above"}, "R6": {"domains"}}.get(code, set())
    if set(parameter or {}) != keys:
        raise ValidationFailedError(f"Rule {code} needs parameters: {sorted(keys)}", field="parameter")
    if not parameter:
        return None
    if code == "R6":
        domains = parameter["domains"]
        if not isinstance(domains, list) or not all(
            isinstance(item, str) and item.strip() for item in domains
        ):
            raise ValidationFailedError("Domains must be a list of names", field="parameter.domains")
        return {"domains": sorted({item.strip().lower().lstrip("@") for item in domains})}
    amounts: dict[str, Decimal] = {}
    for key in sorted(keys):
        try:
            amounts[key] = Decimal(str(parameter[key]))
        except InvalidOperation:
            amounts[key] = Decimal("NaN")
        if not amounts[key].is_finite() or amounts[key] < 0:
            raise ValidationFailedError("Enter a valid amount", field=f"parameter.{key}")
    if code == "R2a" and amounts["min"] > amounts["max"]:
        raise ValidationFailedError("The minimum must not exceed the maximum", field="parameter.min")
    return {key: f"{value:.2f}" for key, value in amounts.items()}


def mask(value: str) -> str:
    """Blacklist entries identify people, so the permanent audit log keeps only a hint."""
    if "@" in value:
        name, domain = value.split("@", 1)
        return f"{name[:1]}***@{domain}"
    return f"***{value[-3:]}"


def _auditable(key: str, value: Any) -> Json:  # noqa: ANN401 - JSON value
    if key == "blacklist":
        value = {kind: [mask(entry) for entry in entries] for kind, entries in value.items()}
    return {"value": value}


class AdminService:
    async def update_rule(
        self,
        session: AsyncSession,
        code: str,
        points: int,
        is_active: bool,
        parameter: Json | None,
        actor: Actor,
    ) -> None:
        await self._lock_settings(session)
        rule = await session.scalar(
            select(RiskRule).where(RiskRule.code == code).execution_options(populate_existing=True)
        )
        if rule is None:
            raise NotFoundError("Rule not found")
        old = {"points": rule.points, "is_active": rule.is_active, "parameter": rule.parameter}
        parameter = _clean_parameter(code, parameter)
        new = {"points": points, "is_active": is_active, "parameter": parameter}
        if old == new:
            return
        rule.points, rule.is_active, rule.parameter = points, is_active, parameter
        audit.record(session, actor, "RiskRule", code, "UPDATED", old, new)
        await self._bump_version(session)

    async def update_settings(
        self, session: AsyncSession, loaded_version: int, values: dict[str, Any], actor: Actor
    ) -> None:
        rows = await self._lock_settings(session)
        # The form replaces every setting, so an outdated one would undo somebody else's change.
        if loaded_version != max(row.rules_version for row in rows.values()):
            raise ConflictError("The configuration was changed by someone else")
        changed = False
        for key, value in values.items():
            row = rows[key]
            if row.value == value:
                continue
            audit.record(
                session,
                actor,
                "SystemSetting",
                key,
                "UPDATED",
                _auditable(key, row.value),
                _auditable(key, value),
            )
            row.value = value
            changed = True
        if changed:
            await self._bump_version(session)

    @staticmethod
    async def _lock_settings(session: AsyncSession) -> dict[str, SystemSetting]:
        """Serialize configuration changes, so versions never collide."""
        rows = await session.scalars(
            select(SystemSetting)
            .order_by(SystemSetting.key)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        result = {row.key: row for row in rows}
        if missing := set(DEFAULT_SETTINGS) - set(result):
            raise RuntimeError(f"Settings are not seeded: {sorted(missing)}")
        return result

    @staticmethod
    async def _bump_version(session: AsyncSession) -> None:
        await session.flush()
        await session.execute(
            update(SystemSetting)
            .values(rules_version=SystemSetting.rules_version + 1)
            .execution_options(synchronize_session=False)
        )
