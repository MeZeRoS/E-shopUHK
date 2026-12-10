"""PostgreSQL scheduler and outbox worker. Run with `python -m app.worker`."""

import asyncio
import contextlib
import signal
import uuid
from collections.abc import Awaitable, Callable
from datetime import date, datetime, timedelta

import structlog
from sqlalchemy.ext.asyncio import AsyncSession

from app.adapters.local import create_local_ports
from app.clock import utcnow
from app.config import get_settings
from app.container import Services, build_services
from app.db.models import ScheduledJob
from app.db.repositories import jobs
from app.db.repositories.audit import SYSTEM
from app.db.repositories.orders import lock_order
from app.db.session import SessionFactory, create_engine, create_session_factory
from app.domain.enums import ExceptionType, JobStatus, JobType, TemplateCode
from app.logging import configure_logging
from app.ports.interfaces import IntegrationError
from app.services.lifecycle import open_exception
from app.services.maintenance import run_daily_maintenance, schedule_daily_maintenance
from app.services.notifications import ALERT_TEMPLATES, alert_admins

log = structlog.get_logger()

POLL_SECONDS = 2
RETRY_DELAYS = (timedelta(seconds=10), timedelta(seconds=60), timedelta(seconds=300))

# A handler returns an error instead of raising when its own database changes must be kept.
Handler = Callable[[AsyncSession, ScheduledJob, datetime], Awaitable[IntegrationError | None]]


def _order_id(job: ScheduledJob) -> uuid.UUID:
    if job.order_id is None:
        raise ValueError(f"Job {job.id} has no order")
    return job.order_id


class Worker:
    def __init__(self, sessions: SessionFactory, services: Services) -> None:
        self._sessions = sessions
        self._services = services
        self._handlers: dict[JobType, Handler] = {
            JobType.TM01_PAYMENT_TIMEOUT: self._payment_timeout,
            JobType.TM02_COD_TIMEOUT: self._cod_timeout,
            JobType.TM03_SLA_CHECK: self._sla_check,
            JobType.BOOK_CARRIER: self._book_carrier,
            JobType.PRINT_LABEL: self._print_label,
            JobType.REFUND_PAYMENT: self._refund,
            JobType.SEND_NOTIFICATION: self._send_notification,
            JobType.EXPORT_INVOICE: self._export_invoice,
            JobType.GDPR_ANONYMIZE: self._daily_maintenance,
        }

    async def run_due_jobs(self, now: datetime | None = None) -> int:
        """Run every job due at `now`, including jobs created on the way. Returns the number run."""
        count = 0
        while True:
            moment = now or utcnow()
            async with self._sessions.begin() as session:
                claimed = await jobs.claim_due(session, moment)
            if not claimed:
                return count
            for job_id in claimed:
                await self._run_one(job_id, moment)
                count += 1

    async def _run_one(self, job_id: uuid.UUID, now: datetime) -> None:
        async with self._sessions.begin() as session:
            job = await jobs.lock_claimed(session, job_id, now)
            if job is None:
                return
            error: Exception | None
            try:
                # The savepoint undoes a failed handler but keeps the retry bookkeeping.
                async with session.begin_nested():
                    error = await self._handlers[job.job_type](session, job, now)
            except Exception as failure:
                error = failure
                await session.refresh(job)
            if error is None:
                job.status = JobStatus.DONE
                job.last_error = None
            else:
                await self._handle_failure(session, job, error, now)

    async def _handle_failure(
        self, session: AsyncSession, job: ScheduledJob, error: Exception, now: datetime
    ) -> None:
        job.attempts += 1
        job.last_error = f"{type(error).__name__}: {error}"[:500]
        permanent = isinstance(error, IntegrationError) and error.permanent
        log.warning("job_failed", job_type=job.job_type.value, job_id=str(job.id), attempts=job.attempts)
        if not permanent and job.attempts <= min(job.max_attempts, len(RETRY_DELAYS)):
            job.status = JobStatus.PENDING
            job.run_at = now + RETRY_DELAYS[job.attempts - 1]
            return
        job.status = JobStatus.FAILED
        log.error("job_gave_up", job_type=job.job_type.value, job_id=str(job.id), error=job.last_error)
        is_alert = job.payload.get("template") in [template.value for template in ALERT_TEMPLATES]
        if job.order_id is None or is_alert:
            return
        # The lock keeps two jobs failing at once from opening two exceptions.
        await lock_order(session, job.order_id)
        await open_exception(session, job.order_id, ExceptionType.INTEGRACE, now, SYSTEM)
        await alert_admins(
            session,
            job.order_id,
            TemplateCode.INTEGRATION_ALERT,
            job.job_type.value,
            f"job:{job.id}:{now.timestamp():.0f}",
            now,
        )

    async def _payment_timeout(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        await self._services.payments.expire(session, _order_id(job), now)

    async def _cod_timeout(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        await self._services.cod.expire(session, _order_id(job), now)

    async def _sla_check(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        await self._services.exceptions.check_sla(session, uuid.UUID(job.payload["exception_id"]), now)

    async def _export_invoice(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        await self._services.invoicing.export(session, _order_id(job))

    async def _daily_maintenance(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        await run_daily_maintenance(session, now)

    async def _book_carrier(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        await self._services.preparation.book_carrier(session, _order_id(job), now)

    async def _print_label(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        reprint = bool(job.payload.get("reprint", False))
        await self._services.preparation.print_label(session, _order_id(job), now, reprint=reprint)

    async def _refund(self, session: AsyncSession, job: ScheduledJob, now: datetime) -> None:
        await self._services.payments.refund(session, uuid.UUID(job.payload["payment_id"]))

    async def _send_notification(
        self, session: AsyncSession, job: ScheduledJob, now: datetime
    ) -> IntegrationError | None:
        return await self._services.notifications.deliver(session, job, now)

    async def run_forever(self, stop: asyncio.Event) -> None:
        log.info("worker_started")
        scheduled_on: date | None = None
        while not stop.is_set():
            try:
                now = utcnow()
                if scheduled_on != now.date():
                    # Also restores the daily job after a longer outage or a failed run.
                    async with self._sessions.begin() as session:
                        await schedule_daily_maintenance(session, now)
                    scheduled_on = now.date()
                await self.run_due_jobs()
            except Exception:
                # For example a database restart: keep polling.
                log.exception("worker_poll_failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), POLL_SECONDS)
        log.info("worker_stopped")


async def main() -> None:
    configure_logging()
    settings = get_settings()
    engine = create_engine(settings.database_url)
    worker = Worker(
        create_session_factory(engine), build_services(settings, create_local_ports(settings.var_dir))
    )
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for name in (signal.SIGINT, signal.SIGTERM):
        # Works on Windows too, where loop.add_signal_handler is unavailable.
        signal.signal(name, lambda *_: loop.call_soon_threadsafe(stop.set))
    try:
        await worker.run_forever(stop)
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
