"""E02, E03, T03: payment webhook, timeout and refunds (FR-05..FR-07)."""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Payment, ProcessedWebhook
from app.db.repositories import audit, jobs
from app.db.repositories.audit import SYSTEM
from app.db.repositories.orders import lock_order
from app.domain.enums import (
    CancelReason,
    ExceptionType,
    OrderStatus,
    PaymentMethod,
    PaymentStatus,
    RoutingPath,
    TemplateCode,
)
from app.ports.interfaces import PaymentGatewayPort
from app.services.lifecycle import (
    cancel_order,
    enqueue_refund,
    has_accepted_payment,
    open_exception,
    transition,
)
from app.services.triage import OrderTriageService


async def register_webhook(session: AsyncSession, source: str, event_id: str) -> bool:
    """Return False for a duplicate delivery. A concurrent duplicate waits for the first to commit."""
    statement = (
        insert(ProcessedWebhook)
        .values(webhook_source=source, external_event_id=event_id)
        .on_conflict_do_nothing()
        .returning(ProcessedWebhook.external_event_id)
    )
    return (await session.execute(statement)).scalar_one_or_none() is not None


class PaymentService:
    def __init__(self, triage: OrderTriageService, gateway: PaymentGatewayPort) -> None:
        self._triage = triage
        self._gateway = gateway

    async def receive(
        self, session: AsyncSession, external_id: str, order_id: uuid.UUID, amount: Decimal, now: datetime
    ) -> bool:
        """Process a verified `PAID` webhook. Returns False for a duplicate."""
        if not await register_webhook(session, "payment", external_id):
            return False
        order = await lock_order(session, order_id)
        awaiting = order.status is OrderStatus.CEKA_NA_PLATBU
        late = order.status is OrderStatus.ZRUSENA
        in_exception = order.status is OrderStatus.VYJIMKA
        settled = order.payment_method is PaymentMethod.DOBIRKA or await has_accepted_payment(
            session, order.id
        )
        matches = amount == order.total_amount
        accepted = matches and (awaiting or late or (in_exception and not settled))
        payment = Payment(
            id=uuid.uuid4(),
            order_id=order.id,
            payment_type=PaymentMethod.ONLINE,
            amount=amount,
            status=PaymentStatus.PRIJATA if accepted else PaymentStatus.NESOULAD,
            external_id=external_id,
            received_at=now,
        )
        session.add(payment)
        await session.flush()
        audit.record(
            session,
            SYSTEM,
            "Order",
            order.id,
            "PAYMENT_RECEIVED",
            new={"amount": str(amount), "status": payment.status.value, "external_id": external_id},
        )
        if awaiting:
            await jobs.cancel(session, f"TM01:{order.id}")
            if matches:
                await self._triage.evaluate(session, order, now)
            else:
                order.routing_path = RoutingPath.VYJIMKA
                transition(session, order, OrderStatus.VYJIMKA, SYSTEM)
                await open_exception(session, order.id, ExceptionType.PLATBA_NESOULAD, now, SYSTEM)
        elif settled or not in_exception:
            # Canceled order, or a second payment for one already settled: return the money.
            # Otherwise the Order Manager is already deciding about a mismatched payment.
            await enqueue_refund(session, payment, now)
        return True

    @staticmethod
    async def expire(session: AsyncSession, order_id: uuid.UUID, now: datetime) -> None:
        order = await lock_order(session, order_id)
        if order.status is OrderStatus.CEKA_NA_PLATBU:
            await cancel_order(
                session, order, CancelReason.NEZAPLACENO, TemplateCode.CANCEL_UNPAID, now, SYSTEM
            )

    async def refund(self, session: AsyncSession, payment_id: uuid.UUID) -> None:
        payment = await session.scalar(select(Payment).where(Payment.id == payment_id).with_for_update())
        if payment is None or payment.status is PaymentStatus.REFUNDOVANA:
            return
        # The payment id is the idempotency key, so a repeated job cannot refund twice.
        await self._gateway.refund(payment.external_id, payment.amount, idempotency_key=str(payment.id))
        old = payment.status
        payment.status = PaymentStatus.REFUNDOVANA
        audit.record(
            session,
            SYSTEM,
            "Order",
            payment.order_id,
            "PAYMENT_REFUNDED",
            {"status": old.value},
            {"status": payment.status.value, "amount": str(payment.amount)},
        )
