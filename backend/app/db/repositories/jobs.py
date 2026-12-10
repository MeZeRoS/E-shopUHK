"""Transactional outbox: jobs are written in the same transaction as the state change."""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Json, ScheduledJob
from app.domain.enums import JobStatus, JobType

CLAIM_LIMIT = 20
# A job still PROCESSING after this long belongs to a crashed worker.
CLAIM_LEASE = timedelta(seconds=30)


async def enqueue(
    session: AsyncSession,
    job_type: JobType,
    run_at: datetime,
    *,
    order_id: uuid.UUID | None = None,
    payload: Json | None = None,
    dedup_key: str | None = None,
) -> None:
    statement = insert(ScheduledJob).values(
        id=uuid.uuid4(),
        job_type=job_type,
        order_id=order_id,
        payload=payload or {},
        dedup_key=dedup_key,
        run_at=run_at,
        status=JobStatus.PENDING,
    )
    await session.execute(statement.on_conflict_do_nothing(index_elements=[ScheduledJob.dedup_key]))


async def cancel(session: AsyncSession, dedup_key: str) -> None:
    await session.execute(
        update(ScheduledJob)
        .where(ScheduledJob.dedup_key == dedup_key, ScheduledJob.status == JobStatus.PENDING)
        .values(status=JobStatus.CANCELLED)
    )


async def cancel_for_order(session: AsyncSession, order_id: uuid.UUID, types: Sequence[JobType]) -> None:
    await session.execute(
        update(ScheduledJob)
        .where(
            ScheduledJob.order_id == order_id,
            ScheduledJob.job_type.in_(types),
            ScheduledJob.status.in_([JobStatus.PENDING, JobStatus.FAILED]),
        )
        .values(status=JobStatus.CANCELLED)
    )


async def requeue_failed(
    session: AsyncSession, order_id: uuid.UUID, now: datetime, job_type: JobType | None = None
) -> int:
    statement = (
        update(ScheduledJob)
        .where(ScheduledJob.order_id == order_id, ScheduledJob.status == JobStatus.FAILED)
        .values(status=JobStatus.PENDING, attempts=0, run_at=now)
        .returning(ScheduledJob.id)
    )
    if job_type is not None:
        statement = statement.where(ScheduledJob.job_type == job_type)
    return len((await session.execute(statement)).all())


async def claim_due(session: AsyncSession, now: datetime) -> list[uuid.UUID]:
    await session.execute(
        update(ScheduledJob)
        .where(
            ScheduledJob.id.in_(
                select(ScheduledJob.id)
                .where(
                    ScheduledJob.status == JobStatus.PROCESSING,
                    ScheduledJob.updated_at < now - CLAIM_LEASE,
                )
                .with_for_update(skip_locked=True)
            )
        )
        .values(status=JobStatus.PENDING)
        .execution_options(synchronize_session=False)
    )
    ids = list(
        await session.scalars(
            select(ScheduledJob.id)
            .where(ScheduledJob.status == JobStatus.PENDING, ScheduledJob.run_at <= now)
            .order_by(ScheduledJob.run_at)
            .limit(CLAIM_LIMIT)
            .with_for_update(skip_locked=True)
        )
    )
    if ids:
        await session.execute(
            update(ScheduledJob)
            .where(ScheduledJob.id.in_(ids))
            .values(status=JobStatus.PROCESSING, updated_at=now)
            .execution_options(synchronize_session=False)
        )
    return ids


async def lock_claimed(session: AsyncSession, job_id: uuid.UUID, claimed_at: datetime) -> ScheduledJob | None:
    """Return the job only if this worker's claim is still valid."""
    return await session.scalar(
        select(ScheduledJob)
        .where(
            ScheduledJob.id == job_id,
            ScheduledJob.status == JobStatus.PROCESSING,
            ScheduledJob.updated_at == claimed_at,
        )
        .with_for_update(skip_locked=True)
    )
