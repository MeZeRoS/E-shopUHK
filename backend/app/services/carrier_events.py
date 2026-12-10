"""E06, T14, E07: delivery and return webhooks, invoicing and accounting export (FR-29..FR-31)."""

import asyncio
import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.clock import PRAGUE
from app.db.models import Invoice, Order, Payment, Shipment
from app.db.repositories import audit, jobs, stock
from app.db.repositories.audit import SYSTEM
from app.db.repositories.orders import get_order_full, lock_customer, lock_order, lock_shipment
from app.db.repositories.sequences import next_invoice_number
from app.domain.enums import (
    ExceptionType,
    JobType,
    OrderStatus,
    PaymentMethod,
    PaymentStatus,
    ReservationStatus,
    ShipmentStatus,
    TemplateCode,
)
from app.domain.exceptions import NotFoundError
from app.ports.interfaces import AccountingPort
from app.presenters.invoices import InvoiceData, accounting_document, build_isdoc, render_invoice
from app.services.lifecycle import notify, open_exception, transition
from app.services.payments import register_webhook


class InvoicingService:
    def __init__(self, accounting: AccountingPort) -> None:
        self._accounting = accounting

    async def issue(
        self, session: AsyncSession, order_id: uuid.UUID, delivered: datetime, now: datetime
    ) -> None:
        order = await get_order_full(session, order_id)
        number = await next_invoice_number(session, now)
        data = InvoiceData.from_order(
            order, number, now.astimezone(PRAGUE).date(), delivered.astimezone(PRAGUE).date()
        )
        session.add(
            Invoice(
                order_id=order_id,
                invoice_number=number,
                issue_date=data.issue_date,
                tax_date=data.tax_date,
                total_amount=data.total,
                pdf_bytes=await asyncio.to_thread(render_invoice, data),
                isdoc_xml=build_isdoc(data),
            )
        )
        audit.record(session, SYSTEM, "Order", order_id, "INVOICE_ISSUED", new={"invoice_number": number})

    async def export(self, session: AsyncSession, order_id: uuid.UUID) -> None:
        invoice = (
            await session.scalars(select(Invoice).where(Invoice.order_id == order_id).with_for_update())
        ).one()
        if invoice.exported_to_accounting:
            return
        order_number = await session.scalar(select(Order.order_number).where(Order.id == order_id))
        document = accounting_document(invoice, order_number or "")
        await self._accounting.export_invoice(document, invoice.isdoc_xml)
        invoice.exported_to_accounting = True


class CarrierWebhookService:
    def __init__(self, invoicing: InvoicingService) -> None:
        self._invoicing = invoicing

    async def delivered(
        self,
        session: AsyncSession,
        event_id: str,
        tracking_number: str,
        occurred_at: datetime,
        collected: Decimal | None,
        now: datetime,
    ) -> bool:
        if not await register_webhook(session, "carrier", event_id):
            return False
        order, shipment = await self._lock(session, tracking_number)
        if order.status is OrderStatus.DORUCENA:
            return False
        transition(session, order, OrderStatus.DORUCENA, SYSTEM)
        shipment.status = ShipmentStatus.DORUCENA
        shipment.delivered_at = occurred_at
        if order.payment_method is PaymentMethod.DOBIRKA:
            amount = order.total_amount if collected is None else collected
            matches = amount == order.total_amount
            session.add(
                Payment(
                    order_id=order.id,
                    payment_type=PaymentMethod.DOBIRKA,
                    amount=amount,
                    status=PaymentStatus.PRIJATA if matches else PaymentStatus.NESOULAD,
                    external_id=f"COD-{shipment.id}",
                    received_at=now,
                )
            )
            if not matches:
                await open_exception(session, order.id, ExceptionType.PLATBA_NESOULAD, now, SYSTEM)
        customer = await lock_customer(session, order.customer_id)
        customer.completed_orders_count += 1
        await session.flush()
        await self._invoicing.issue(session, order.id, occurred_at, now)
        await stock.close_reservations(session, order.id, ReservationStatus.SPLNENA)
        await jobs.enqueue(
            session, JobType.EXPORT_INVOICE, now, order_id=order.id, dedup_key=f"export:{order.id}"
        )
        await notify(session, order.id, TemplateCode.ORDER_DELIVERED_INVOICE, now)
        return True

    async def returned(self, session: AsyncSession, event_id: str, tracking_number: str) -> bool:
        if not await register_webhook(session, "carrier", event_id):
            return False
        order, shipment = await self._lock(session, tracking_number)
        if order.status in (OrderStatus.VRACENA, OrderStatus.NEDORUCENA):
            # The warehouse already took the parcel in by hand (UC-05 alt 2a).
            return False
        transition(session, order, OrderStatus.VRACENA, SYSTEM)
        shipment.status = ShipmentStatus.VRACENA
        return True

    @staticmethod
    async def _lock(session: AsyncSession, tracking_number: str) -> tuple[Order, Shipment]:
        order_id = await session.scalar(
            select(Shipment.order_id).where(Shipment.tracking_number == tracking_number)
        )
        if order_id is None:
            raise NotFoundError("Unknown tracking number")
        return await lock_order(session, order_id), await lock_shipment(session, order_id)
