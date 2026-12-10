"""Daily GDPR anonymization (NFR-08) and overdue-timer monitoring (NFR-13)."""

import uuid
from datetime import datetime, time, timedelta

import structlog
from sqlalchemy import String, cast, exists, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.clock import PRAGUE
from app.db.models import (
    Customer,
    Notification,
    Order,
    OrderException,
    ProcessedWebhook,
    ScheduledJob,
    User,
)
from app.db.repositories import audit, jobs
from app.db.repositories.audit import SYSTEM
from app.db.session import SessionFactory
from app.domain.enums import (
    JobStatus,
    JobType,
    NotificationChannel,
    NotificationStatus,
    OrderStatus,
    PaymentMethod,
    Role,
    TemplateCode,
)
from app.domain.state_machine import TERMINAL_STATES
from app.ports.interfaces import Message, NotificationPort
from app.presenters.notification_templates import render
from app.services.payments import register_webhook

log = structlog.get_logger()

ANONYMIZED = "[anonymizováno]"
OVERDUE_AFTER = timedelta(minutes=2)
ALERT_SOURCE = "monitoring"
TIMER_TYPES = (JobType.TM01_PAYMENT_TIMEOUT, JobType.TM02_COD_TIMEOUT, JobType.TM03_SLA_CHECK)


def months_before(moment: datetime, months: int) -> datetime:
    index = moment.year * 12 + moment.month - 1 - months
    # Day 28 exists in every month. Late in a month this keeps data up to three days longer.
    return moment.replace(year=index // 12, month=index % 12 + 1, day=min(moment.day, 28))


async def schedule_daily_maintenance(session: AsyncSession, now: datetime) -> None:
    """Queue the next run at 03:00 Prague time. The key keeps it to one per day."""
    day = now.astimezone(PRAGUE).date() + timedelta(days=1)
    run_at = datetime.combine(day, time(3), PRAGUE)
    await jobs.enqueue(session, JobType.GDPR_ANONYMIZE, run_at, dedup_key=f"gdpr:{day.isoformat()}")


async def anonymize_inactive_customers(session: AsyncSession, now: datetime, cutoff_months: int = 36) -> int:
    """Anonymize long-inactive customers without open orders. Issued invoices are kept by law."""
    customers = list(
        await session.scalars(
            select(Customer)
            .where(
                Customer.anonymized_at.is_(None),
                func.coalesce(Customer.last_order_at, Customer.created_at)
                < months_before(now, cutoff_months),
                ~exists().where(Order.customer_id == Customer.id, Order.status.not_in(TERMINAL_STATES)),
            )
            .order_by(Customer.id)
            .with_for_update(skip_locked=True)
        )
    )
    for customer in customers:
        customer.first_name = ANONYMIZED
        customer.last_name = ANONYMIZED
        customer.email = f"{customer.id}@anonymized.invalid"
        customer.phone = ""
        customer.anonymized_at = now
        audit.record(session, SYSTEM, "Customer", customer.id, "ANONYMIZED")
    if customers:
        orders = select(Order.id).where(Order.customer_id.in_([customer.id for customer in customers]))
        blank = {"street": ANONYMIZED, "city": ANONYMIZED, "postal_code": "00000", "country": "CZ"}
        await session.execute(
            update(Order)
            .where(Order.id.in_(orders))
            # Keep updated_at: it dates the return for the 12-month COD count.
            .values(shipping_address=blank, billing_address=blank, updated_at=Order.updated_at)
            .execution_options(synchronize_session=False)
        )
        await session.execute(
            update(Notification)
            .where(Notification.order_id.in_(orders))
            .values(recipient=ANONYMIZED)
            .execution_options(synchronize_session=False)
        )
        await session.execute(
            update(OrderException)
            .where(OrderException.order_id.in_(orders))
            .values(contacts=[])
            .execution_options(synchronize_session=False)
        )
        await session.execute(
            update(OrderException)
            .where(OrderException.order_id.in_(orders), OrderException.rejection_reason.is_not(None))
            .values(rejection_reason=ANONYMIZED)
            .execution_options(synchronize_session=False)
        )
    return len(customers)


async def refresh_unclaimed_counts(session: AsyncSession, now: datetime) -> None:
    """Drop COD returns older than 12 months from the count used by rule R4."""
    recent = (
        select(func.count())
        .select_from(Order)
        .where(
            Order.customer_id == Customer.id,
            Order.payment_method == PaymentMethod.DOBIRKA,
            Order.status == OrderStatus.NEDORUCENA,
            Order.updated_at >= months_before(now, 12),
        )
        .scalar_subquery()
    )
    await session.execute(
        update(Customer)
        .where(Customer.unclaimed_cod_12m_count > 0, Customer.unclaimed_cod_12m_count != recent)
        .values(unclaimed_cod_12m_count=recent)
        .execution_options(synchronize_session=False)
    )


async def run_daily_maintenance(session: AsyncSession, now: datetime) -> None:
    count = await anonymize_inactive_customers(session, now)
    await refresh_unclaimed_counts(session, now)
    await schedule_daily_maintenance(session, now)
    log.info("daily_maintenance_done", anonymized=count)


class MonitoringService:
    """Runs in the API process, because a stopped worker cannot report itself."""

    def __init__(self, port: NotificationPort) -> None:
        self._port = port

    async def check_overdue_timers(self, sessions: SessionFactory, now: datetime) -> int:
        async with sessions() as session:
            overdue = list(
                await session.scalars(
                    select(ScheduledJob.id)
                    .where(
                        ScheduledJob.job_type.in_(TIMER_TYPES),
                        ScheduledJob.status.in_([JobStatus.PENDING, JobStatus.PROCESSING]),
                        ScheduledJob.run_at < now - OVERDUE_AFTER,
                        ~exists().where(
                            ProcessedWebhook.webhook_source == ALERT_SOURCE,
                            ProcessedWebhook.external_event_id == cast(ScheduledJob.id, String),
                        ),
                    )
                    .order_by(ScheduledJob.run_at)
                    .limit(20)
                )
            )
        alerted = 0
        for job_id in overdue:
            async with sessions.begin() as session:
                alerted += await self._alert(session, job_id, now)
        return alerted

    async def _alert(self, session: AsyncSession, job_id: uuid.UUID, now: datetime) -> bool:
        # One alert per timer, even with several API processes.
        if not await register_webhook(session, ALERT_SOURCE, str(job_id)):
            return False
        job, order = (
            await session.execute(
                select(ScheduledJob, Order)
                .join(Order, Order.id == ScheduledJob.order_id)
                .where(ScheduledJob.id == job_id)
            )
        ).one()
        log.error("timer_overdue", job_type=job.job_type.value, job_id=str(job_id))
        context = {"order_number": order.order_number, "detail": f"{job.job_type.value} (zpožděný časovač)"}
        subject, body = render(TemplateCode.INTEGRATION_ALERT, context, sms=False)
        for email in await session.scalars(select(User.email).where(User.role == Role.ADMIN, User.is_active)):
            await self._port.send(Message(NotificationChannel.EMAIL, email, subject, body))
            session.add(
                Notification(
                    order_id=order.id,
                    channel=NotificationChannel.EMAIL,
                    template_code=TemplateCode.INTEGRATION_ALERT.value,
                    recipient=email,
                    status=NotificationStatus.ODESLANO,
                    sent_at=now,
                )
            )
        return True
