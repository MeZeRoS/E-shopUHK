"""T04, G03: risk evaluation and routing (FR-08, FR-09, FR-11)."""

from datetime import datetime

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Customer, Order, RiskAssessment
from app.db.repositories.audit import SYSTEM
from app.db.repositories.runtime_config import RuntimeConfig, load_config, load_rules
from app.domain.enums import ExceptionType, OrderStatus, RoutingPath
from app.domain.risk_engine import (
    MAX_SCORE,
    AppliedRule,
    RiskInput,
    RiskResult,
    RiskScoringEngine,
    RuleConfig,
    route,
)
from app.services.cod_verification import CodVerificationService
from app.services.lifecycle import open_exception, transition
from app.services.preparation import start_preparation

log = structlog.get_logger()


class OrderTriageService:
    def __init__(self, cod: CodVerificationService) -> None:
        self._cod = cod

    async def evaluate(self, session: AsyncSession, order: Order, now: datetime) -> RiskAssessment:
        """Score a locked order that has just been reserved (COD) or paid (ONLINE)."""
        transition(session, order, OrderStatus.HODNOCENA, SYSTEM)
        config = await load_config(session)
        customer = (
            await session.scalars(
                select(Customer)
                .where(Customer.id == order.customer_id)
                .execution_options(populate_existing=True)
            )
        ).one()
        result, path = self._score(order, customer, config, await load_rules(session))

        assessment = RiskAssessment(
            order_id=order.id,
            score=result.score,
            routing_path=path,
            applied_rules=[
                {"code": r.code, "description": r.description, "points": r.points}
                for r in result.applied_rules
            ],
            rules_version=config.rules_version,
            created_at=now,
        )
        session.add(assessment)
        order.routing_path = path

        extra = {"score": result.score, "routing_path": path.value}
        if path is RoutingPath.VYJIMKA:
            transition(session, order, OrderStatus.VYJIMKA, SYSTEM, extra)
            await open_exception(session, order.id, ExceptionType.RIZIKO, now, SYSTEM)
        elif path is RoutingPath.SMS:
            transition(session, order, OrderStatus.CEKA_NA_OVERENI_COD, SYSTEM, extra)
            await self._cod.start(session, order, config.tm02_minutes, now)
        else:
            transition(session, order, OrderStatus.SCHVALENA_K_PRIPRAVE, SYSTEM, extra)
            await start_preparation(session, order, now, SYSTEM)
        return assessment

    @staticmethod
    def _score(
        order: Order, customer: Customer, config: RuntimeConfig, rules: list[RuleConfig]
    ) -> tuple[RiskResult, RoutingPath]:
        try:
            result = RiskScoringEngine(rules).evaluate(
                RiskInput(
                    completed_orders_count=customer.completed_orders_count,
                    unclaimed_cod_12m_count=customer.unclaimed_cod_12m_count,
                    total_amount=order.total_amount,
                    payment_method=order.payment_method,
                    shipping_address=order.shipping_address,
                    billing_address=order.billing_address,
                    email=customer.email,
                    is_blacklisted=customer.is_blacklisted
                    or customer.email.casefold() in config.blacklist_emails
                    or customer.phone in config.blacklist_phones,
                )
            )
            return result, route(
                result.score, order.payment_method, config.threshold_sms, config.threshold_exception
            )
        except Exception:
            # Fail safe: a person decides when the engine cannot.
            log.exception("risk_evaluation_failed", order_id=str(order.id))
            fallback = AppliedRule("ERR", "Automatické hodnocení selhalo, nutná ruční kontrola", MAX_SCORE)
            return RiskResult(MAX_SCORE, (fallback,)), RoutingPath.VYJIMKA
