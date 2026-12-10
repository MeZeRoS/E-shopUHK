"""T07, G04, T08: Order Manager exception workflow (UC-01, FR-15..FR-20)."""

import uuid
from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Order, OrderException, User
from app.db.repositories import audit, jobs
from app.db.repositories.audit import Actor
from app.db.repositories.orders import lock_order
from app.domain.enums import (
    OPEN_EXCEPTION_STATUSES,
    CancelReason,
    ExceptionStatus,
    ExceptionType,
    OrderStatus,
    PaymentStatus,
    TemplateCode,
)
from app.domain.exceptions import ConflictError, NotFoundError, ValidationFailedError
from app.services.lifecycle import cancel_order, has_accepted_payment, refund_payments, transition
from app.services.notifications import alert_admins
from app.services.preparation import start_preparation


class ExceptionService:
    async def claim(self, session: AsyncSession, exception_id: uuid.UUID, version: int, user: User) -> None:
        claimed = await session.scalar(
            update(OrderException)
            .where(
                OrderException.id == exception_id,
                OrderException.version == version,
                OrderException.status == ExceptionStatus.OTEVRENA,
            )
            .values(
                status=ExceptionStatus.V_RESENI,
                assignee_id=user.id,
                version=OrderException.version + 1,
            )
            .returning(OrderException.id)
            .execution_options(synchronize_session=False)
        )
        if claimed is None:
            if await session.get(OrderException, exception_id) is None:
                raise NotFoundError("Exception not found")
            raise ConflictError("The exception was changed or claimed by someone else")
        self._audit(
            session, exception_id, user, "CLAIMED", ExceptionStatus.OTEVRENA, ExceptionStatus.V_RESENI
        )

    async def release(self, session: AsyncSession, exception_id: uuid.UUID, user: User) -> None:
        item = await self._lock_claimed(session, exception_id, user)
        item.status = ExceptionStatus.OTEVRENA
        item.assignee_id = None
        item.version += 1
        self._audit(session, item.id, user, "RELEASED", ExceptionStatus.V_RESENI, ExceptionStatus.OTEVRENA)

    async def add_contact(
        self,
        session: AsyncSession,
        exception_id: uuid.UUID,
        user: User,
        channel: str,
        outcome: str,
        note: str,
        now: datetime,
    ) -> None:
        item = await self._lock_claimed(session, exception_id, user)
        entry = {
            "channel": channel,
            "outcome": outcome,
            "note": note,
            "timestamp": now.isoformat(),
            "author": user.full_name,
        }
        item.contacts = [*item.contacts, entry]
        # Outcome and note are free text about a customer, so they stay out of the audit log.
        audit.record(
            session,
            Actor.user(user.id),
            "OrderException",
            item.id,
            "CONTACT_LOGGED",
            new={"channel": channel},
        )

    async def approve(
        self, session: AsyncSession, exception_id: uuid.UUID, user: User, now: datetime
    ) -> None:
        order, item = await self._lock_both(session, exception_id, user)
        actor = Actor.user(user.id)
        self._resolve(session, item, ExceptionStatus.SCHVALENA, user, now)
        match item.exception_type:
            case ExceptionType.PLATBA_NESOULAD if order.status is OrderStatus.DORUCENA:
                # The carrier collected another COD amount. Approval accepts the difference.
                pass
            case ExceptionType.RIZIKO | ExceptionType.PLATBA_NESOULAD:
                if await has_accepted_payment(session, order.id):
                    # The customer paid the right amount later, so the wrong payments go back.
                    await refund_payments(session, order.id, now, [PaymentStatus.NESOULAD])
                transition(session, order, OrderStatus.SCHVALENA_K_PRIPRAVE, actor)
                await start_preparation(session, order, now, actor)
            case ExceptionType.CHYBI_ZBOZI:
                transition(session, order, OrderStatus.V_PRIPRAVE, actor)
            case ExceptionType.INTEGRACE:
                # The order keeps its state. Its failed calls run again with fresh retries.
                await jobs.requeue_failed(session, order.id, now)

    async def reject(
        self, session: AsyncSession, exception_id: uuid.UUID, user: User, reason: str, now: datetime
    ) -> None:
        reason = reason.strip()
        if not reason:
            raise ValidationFailedError("A rejection reason is required", field="reason")
        order, item = await self._lock_both(session, exception_id, user)
        actor = Actor.user(user.id)
        if item.exception_type is ExceptionType.INTEGRACE:
            if order.status is OrderStatus.V_PRIPRAVE:
                transition(session, order, OrderStatus.VYJIMKA, actor)
            elif order.status is not OrderStatus.VYJIMKA:
                raise ConflictError("The order can no longer be canceled, resolve the integration instead")
        await cancel_order(
            session, order, CancelReason.ZAMITNUTO_OM, TemplateCode.CANCEL_REJECTED_OM, now, actor
        )
        await refund_payments(session, order.id, now)
        # Other open exceptions of a canceled order can no longer be decided.
        siblings = await session.scalars(
            select(OrderException)
            .where(OrderException.order_id == order.id, OrderException.status.in_(OPEN_EXCEPTION_STATUSES))
            .order_by(OrderException.id)
            .with_for_update()
        )
        for sibling in siblings:
            sibling.rejection_reason = reason
            self._resolve(session, sibling, ExceptionStatus.ZAMITNUTA, user, now)

    async def check_sla(self, session: AsyncSession, exception_id: uuid.UUID, now: datetime) -> None:
        """TM-03: alert the e-shop manager once about an exception that is still open."""
        item = await session.scalar(
            select(OrderException).where(OrderException.id == exception_id).with_for_update()
        )
        if item is None or item.status not in OPEN_EXCEPTION_STATUSES or item.sla_breached_notified:
            return
        item.sla_breached_notified = True
        await alert_admins(
            session,
            item.order_id,
            TemplateCode.SLA_BREACH_ALERT,
            item.exception_type.value,
            f"sla:{item.id}",
            now,
        )

    async def _lock_both(
        self, session: AsyncSession, exception_id: uuid.UUID, user: User
    ) -> tuple[Order, OrderException]:
        order_id = await session.scalar(
            select(OrderException.order_id).where(OrderException.id == exception_id)
        )
        if order_id is None:
            raise NotFoundError("Exception not found")
        order = await lock_order(session, order_id)
        return order, await self._lock_claimed(session, exception_id, user)

    @staticmethod
    async def _lock_claimed(session: AsyncSession, exception_id: uuid.UUID, user: User) -> OrderException:
        item = await session.scalar(
            select(OrderException)
            .where(OrderException.id == exception_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if item is None:
            raise NotFoundError("Exception not found")
        if item.status is not ExceptionStatus.V_RESENI or item.assignee_id != user.id:
            raise ConflictError("Claim the exception first")
        return item

    def _resolve(
        self, session: AsyncSession, item: OrderException, status: ExceptionStatus, user: User, now: datetime
    ) -> None:
        old = item.status
        item.status = status
        item.assignee_id = user.id
        item.resolved_at = now
        item.version += 1
        self._audit(session, item.id, user, "RESOLVED", old, status)

    @staticmethod
    def _audit(
        session: AsyncSession,
        exception_id: uuid.UUID,
        user: User,
        action: str,
        old: ExceptionStatus,
        new: ExceptionStatus,
    ) -> None:
        audit.record(
            session,
            Actor.user(user.id),
            "OrderException",
            exception_id,
            action,
            {"status": old.value},
            {"status": new.value},
        )
