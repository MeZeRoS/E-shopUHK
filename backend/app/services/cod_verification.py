"""T05, E04, E05, T06: single-use COD confirmation (FR-12..FR-14)."""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from cryptography.fernet import Fernet
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CodVerification, Order, ScheduledJob
from app.db.repositories import audit, jobs
from app.db.repositories.audit import SYSTEM
from app.db.repositories.orders import lock_order
from app.domain.enums import (
    CancelReason,
    CodStatus,
    JobStatus,
    JobType,
    NotificationChannel,
    OrderStatus,
    TemplateCode,
)
from app.domain.exceptions import TokenInvalidError
from app.services.lifecycle import cancel_order, notify, transition
from app.services.preparation import start_preparation

ENCRYPTED_TOKEN_KEY = "token_enc"  # noqa: S105 - payload key name


@dataclass(frozen=True)
class CodSummary:
    order_number: str
    amount: Decimal
    expires_at: datetime


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def scrub_tokens(session: AsyncSession, order_id: uuid.UUID) -> None:
    """Erase encrypted tokens from the outbox once they are no longer needed."""
    await session.execute(
        update(ScheduledJob)
        .where(
            ScheduledJob.order_id == order_id,
            # A running job is locked by its worker, which removes the token itself.
            ScheduledJob.status != JobStatus.PROCESSING,
            ScheduledJob.payload.has_key(ENCRYPTED_TOKEN_KEY),
        )
        .values(payload=ScheduledJob.payload.op("-")(ENCRYPTED_TOKEN_KEY))
        .execution_options(synchronize_session=False)
    )


class CodVerificationService:
    def __init__(self, encryption_key: str) -> None:
        self._fernet = Fernet(encryption_key)

    def decrypt(self, value: str) -> str:
        return self._fernet.decrypt(value.encode()).decode()

    async def start(self, session: AsyncSession, order: Order, minutes: int, now: datetime) -> None:
        token = secrets.token_urlsafe(32)
        expires_at = now + timedelta(minutes=minutes)
        session.add(
            CodVerification(
                order_id=order.id,
                token_hash=hash_token(token),
                sent_at=now,
                expires_at=expires_at,
                status=CodStatus.CEKA,
            )
        )
        payload = {ENCRYPTED_TOKEN_KEY: self._fernet.encrypt(token.encode()).decode()}
        for channel in NotificationChannel:
            await notify(
                session, order.id, TemplateCode.COD_VERIFICATION, now, channel=channel, payload=payload
            )
        await jobs.enqueue(
            session,
            JobType.TM02_COD_TIMEOUT,
            expires_at,
            order_id=order.id,
            dedup_key=f"TM02:{order.id}",
        )

    async def preview(self, session: AsyncSession, token: str, now: datetime) -> CodSummary:
        """Read-only check, so link-preview scanners cannot use up the token."""
        row = (
            await session.execute(
                select(Order.order_number, Order.total_amount, CodVerification.expires_at)
                .join(CodVerification, CodVerification.order_id == Order.id)
                .where(
                    CodVerification.token_hash == hash_token(token),
                    CodVerification.status == CodStatus.CEKA,
                    CodVerification.expires_at > now,
                )
            )
        ).one_or_none()
        if row is None:
            raise TokenInvalidError("Odkaz již neplatí")
        return CodSummary(row.order_number, row.total_amount, row.expires_at)

    async def confirm(self, session: AsyncSession, token: str, now: datetime) -> CodSummary:
        token_hash = hash_token(token)
        order_id = await session.scalar(
            select(CodVerification.order_id).where(CodVerification.token_hash == token_hash)
        )
        if order_id is None:
            raise TokenInvalidError("Odkaz již neplatí")
        # Lock the order first, as the timeout handler does, then consume the token atomically.
        order = await lock_order(session, order_id)
        consumed = (
            await session.execute(
                update(CodVerification)
                .where(
                    CodVerification.token_hash == token_hash,
                    CodVerification.status == CodStatus.CEKA,
                    CodVerification.expires_at > now,
                )
                .values(status=CodStatus.POTVRZENO, confirmed_at=now)
                .returning(CodVerification.expires_at)
                .execution_options(synchronize_session=False)
            )
        ).scalar_one_or_none()
        if consumed is None or order.status is not OrderStatus.CEKA_NA_OVERENI_COD:
            raise TokenInvalidError("Odkaz již neplatí")
        await jobs.cancel(session, f"TM02:{order.id}")
        await scrub_tokens(session, order.id)
        audit.record(session, SYSTEM, "Order", order.id, "COD_CONFIRMED_BY_CUSTOMER")
        transition(session, order, OrderStatus.SCHVALENA_K_PRIPRAVE, SYSTEM)
        await start_preparation(session, order, now, SYSTEM)
        return CodSummary(order.order_number, order.total_amount, consumed)

    @staticmethod
    async def expire(session: AsyncSession, order_id: uuid.UUID, now: datetime) -> None:
        order = await lock_order(session, order_id)
        if order.status is not OrderStatus.CEKA_NA_OVERENI_COD:
            return
        await session.execute(
            update(CodVerification)
            .where(CodVerification.order_id == order_id, CodVerification.status == CodStatus.CEKA)
            .values(status=CodStatus.VYPRSELO)
            .execution_options(synchronize_session=False)
        )
        await scrub_tokens(session, order_id)
        await cancel_order(
            session,
            order,
            CancelReason.NEPOTVRZENA_DOBIRKA,
            TemplateCode.CANCEL_COD_EXPIRED,
            now,
            SYSTEM,
        )
