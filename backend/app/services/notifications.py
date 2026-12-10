"""Outbox delivery of customer and manager messages (FR-33)."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    CodVerification,
    Customer,
    Invoice,
    Notification,
    Order,
    ScheduledJob,
    Shipment,
    User,
)
from app.db.repositories import jobs
from app.domain.enums import (
    CodStatus,
    JobType,
    NotificationChannel,
    NotificationStatus,
    Role,
    TemplateCode,
)
from app.ports.interfaces import IntegrationError, Message, NotificationPort
from app.presenters.formatting import format_czk, format_datetime
from app.presenters.notification_templates import render
from app.services.cod_verification import ENCRYPTED_TOKEN_KEY, CodVerificationService

ALERT_TEMPLATES = (TemplateCode.SLA_BREACH_ALERT, TemplateCode.INTEGRATION_ALERT)


async def alert_admins(
    session: AsyncSession,
    order_id: uuid.UUID,
    template: TemplateCode,
    detail: str,
    key: str,
    now: datetime,
) -> None:
    admins = await session.scalars(select(User.id).where(User.role == Role.ADMIN, User.is_active))
    for user_id in admins:
        await jobs.enqueue(
            session,
            JobType.SEND_NOTIFICATION,
            now,
            order_id=order_id,
            payload={
                "template": template.value,
                "channel": NotificationChannel.EMAIL.value,
                "user_id": str(user_id),
                "detail": detail,
            },
            dedup_key=f"alert:{key}:{user_id}",
        )


class NotificationService:
    def __init__(self, port: NotificationPort, cod: CodVerificationService, public_base_url: str) -> None:
        self._port = port
        self._cod = cod
        self._base_url = public_base_url.rstrip("/")

    async def deliver(
        self, session: AsyncSession, job: ScheduledJob, now: datetime
    ) -> IntegrationError | None:
        """Send one message and log the attempt. A failure is returned so that its log entry is kept."""
        payload = job.payload
        template = TemplateCode(payload["template"])
        channel = NotificationChannel(payload["channel"])
        order = (await session.scalars(select(Order).where(Order.id == job.order_id))).one()

        if template in ALERT_TEMPLATES:
            user = (await session.scalars(select(User).where(User.id == uuid.UUID(payload["user_id"])))).one()
            recipient = user.email
        else:
            customer = (await session.scalars(select(Customer).where(Customer.id == order.customer_id))).one()
            if customer.anonymized_at is not None:
                return None
            recipient = customer.phone if channel is NotificationChannel.SMS else customer.email

        context: dict[str, Any] = {
            "order_number": order.order_number,
            "amount": format_czk(order.total_amount),
            "unavailable": payload.get("unavailable", []),
            "detail": payload.get("detail", ""),
        }
        attachments: dict[str, bytes] = {}
        if template is TemplateCode.COD_VERIFICATION:
            verification = (
                await session.scalars(select(CodVerification).where(CodVerification.order_id == order.id))
            ).one()
            if verification.status is not CodStatus.CEKA or ENCRYPTED_TOKEN_KEY not in payload:
                self._forget_token(job)
                return None
            token = self._cod.decrypt(payload[ENCRYPTED_TOKEN_KEY])
            context["link"] = f"{self._base_url}/cod/confirm/{token}"
            context["expires_at"] = format_datetime(verification.expires_at)
        elif template is TemplateCode.SHIPMENT_TRACKING:
            shipment = (await session.scalars(select(Shipment).where(Shipment.order_id == order.id))).one()
            context |= {
                "carrier": shipment.carrier_code.value,
                "tracking_number": shipment.tracking_number,
            }
        elif template is TemplateCode.ORDER_DELIVERED_INVOICE:
            invoice = (await session.scalars(select(Invoice).where(Invoice.order_id == order.id))).one()
            context["invoice_number"] = invoice.invoice_number
            attachments[f"{invoice.invoice_number}.pdf"] = invoice.pdf_bytes

        subject, body = render(template, context, sms=channel is NotificationChannel.SMS)
        error: IntegrationError | None = None
        try:
            await self._port.send(Message(channel, recipient, subject, body, attachments))
        except IntegrationError as failure:
            error = failure
        session.add(
            Notification(
                order_id=order.id,
                channel=channel,
                template_code=template.value,
                recipient=recipient,
                status=NotificationStatus.CHYBA if error else NotificationStatus.ODESLANO,
                error_detail=str(error) if error else None,
                sent_at=now,
            )
        )
        if error is None:
            self._forget_token(job)
        return error

    @staticmethod
    def _forget_token(job: ScheduledJob) -> None:
        if ENCRYPTED_TOKEN_KEY in job.payload:
            job.payload = {k: v for k, v in job.payload.items() if k != ENCRYPTED_TOKEN_KEY}
