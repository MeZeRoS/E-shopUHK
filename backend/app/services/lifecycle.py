"""Order transitions, exceptions and cancellation shared by all use cases."""

import uuid
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Json, Order, OrderException, Payment
from app.db.repositories import audit, jobs, stock
from app.db.repositories.audit import Actor
from app.db.repositories.runtime_config import load_config
from app.domain.enums import (
    OPEN_EXCEPTION_STATUSES,
    CancelReason,
    ExceptionStatus,
    ExceptionType,
    JobType,
    NotificationChannel,
    OrderStatus,
    PaymentMethod,
    PaymentStatus,
    ReservationStatus,
    TemplateCode,
)
from app.domain.state_machine import OrderStateMachine


def transition(
    session: AsyncSession, order: Order, target: OrderStatus, actor: Actor, extra: Json | None = None
) -> None:
    """Change the status of a locked order and audit it in the same transaction."""
    OrderStateMachine.ensure(order.status, target)
    old = order.status
    order.status = target
    audit.record(
        session,
        actor,
        "Order",
        order.id,
        "STATUS_CHANGE",
        {"status": old.value},
        {"status": target.value, **(extra or {})},
    )


async def notify(
    session: AsyncSession,
    order_id: uuid.UUID,
    template: TemplateCode,
    now: datetime,
    *,
    channel: NotificationChannel = NotificationChannel.EMAIL,
    payload: Json | None = None,
) -> None:
    """Queue one customer message. The key allows each template and channel once per order."""
    await jobs.enqueue(
        session,
        JobType.SEND_NOTIFICATION,
        now,
        order_id=order_id,
        payload={"template": template.value, "channel": channel.value, **(payload or {})},
        dedup_key=f"notify:{order_id}:{template.value}:{channel.value}",
    )


async def open_exception(
    session: AsyncSession, order_id: uuid.UUID, kind: ExceptionType, now: datetime, actor: Actor
) -> OrderException:
    """Open an exception, or return the one of this type that is already open."""
    existing = await session.scalar(
        select(OrderException).where(
            OrderException.order_id == order_id,
            OrderException.exception_type == kind,
            OrderException.status.in_(OPEN_EXCEPTION_STATUSES),
        )
    )
    if existing is not None:
        return existing
    config = await load_config(session)
    item = OrderException(
        id=uuid.uuid4(),
        order_id=order_id,
        exception_type=kind,
        status=ExceptionStatus.OTEVRENA,
        sla_due_at=config.working_hours.add(now, config.tm03_work_hours),
        contacts=[],
        created_at=now,
    )
    session.add(item)
    await session.flush()
    audit.record(
        session,
        actor,
        "OrderException",
        item.id,
        "OPENED",
        new={"exception_type": kind.value, "order_id": str(order_id)},
    )
    await jobs.enqueue(
        session,
        JobType.TM03_SLA_CHECK,
        item.sla_due_at,
        order_id=order_id,
        payload={"exception_id": str(item.id)},
        dedup_key=f"TM03:{item.id}",
    )
    return item


async def has_accepted_payment(session: AsyncSession, order_id: uuid.UUID) -> bool:
    payment_id = await session.scalar(
        select(Payment.id)
        .where(
            Payment.order_id == order_id,
            Payment.payment_type == PaymentMethod.ONLINE,
            Payment.status == PaymentStatus.PRIJATA,
        )
        .limit(1)
    )
    return payment_id is not None


async def refund_payments(
    session: AsyncSession,
    order_id: uuid.UUID,
    now: datetime,
    statuses: Sequence[PaymentStatus] = (PaymentStatus.PRIJATA, PaymentStatus.NESOULAD),
) -> None:
    payments = await session.scalars(
        select(Payment).where(
            Payment.order_id == order_id,
            Payment.payment_type == PaymentMethod.ONLINE,
            Payment.status.in_(statuses),
        )
    )
    for payment in payments:
        await enqueue_refund(session, payment, now)


async def enqueue_refund(session: AsyncSession, payment: Payment, now: datetime) -> None:
    await jobs.enqueue(
        session,
        JobType.REFUND_PAYMENT,
        now,
        order_id=payment.order_id,
        payload={"payment_id": str(payment.id)},
        dedup_key=f"refund:{payment.id}",
    )


async def cancel_order(
    session: AsyncSession,
    order: Order,
    reason: CancelReason,
    template: TemplateCode,
    now: datetime,
    actor: Actor,
    payload: Json | None = None,
) -> None:
    """Cancel a locked order, release its stock and queue the customer email."""
    transition(session, order, OrderStatus.ZRUSENA, actor, {"cancel_reason": reason.value})
    order.cancel_reason = reason
    await stock.close_reservations(session, order.id, ReservationStatus.UVOLNENA)
    await jobs.cancel_for_order(session, order.id, [JobType.BOOK_CARRIER, JobType.PRINT_LABEL])
    await notify(session, order.id, template, now, payload=payload)
