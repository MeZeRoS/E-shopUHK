"""G05 split and join, T09 carrier booking, T12 label printing (FR-21, FR-22, FR-26, FR-27)."""

import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Order, Shipment
from app.db.repositories import audit, jobs
from app.db.repositories.audit import SYSTEM, Actor
from app.db.repositories.orders import get_order_full, lock_order, lock_shipment
from app.domain.enums import JobType, OrderStatus, PaymentMethod, ShipmentStatus, TemplateCode
from app.ports.interfaces import BookingRequest, CarrierPort, PrinterPort
from app.services.lifecycle import notify, transition


async def start_preparation(session: AsyncSession, order: Order, now: datetime, actor: Actor) -> None:
    """G05 split: queue picking and carrier booking at the same time."""
    transition(session, order, OrderStatus.V_PRIPRAVE, actor)
    session.add(
        Shipment(
            order_id=order.id,
            carrier_code=order.carrier_code,
            status=ShipmentStatus.OBJEDNANA,
            cod_amount=order.total_amount if order.payment_method is PaymentMethod.DOBIRKA else None,
        )
    )
    await jobs.enqueue(session, JobType.BOOK_CARRIER, now, order_id=order.id, dedup_key=f"book:{order.id}")


async def join_if_ready(session: AsyncSession, shipment: Shipment, now: datetime) -> bool:
    """G05 join: the caller holds the shipment lock, so only the second branch to finish sees both."""
    if (
        shipment.status is ShipmentStatus.ZABALENA
        and shipment.label_data is not None
        and not shipment.label_printed
    ):
        await jobs.enqueue(
            session,
            JobType.PRINT_LABEL,
            now,
            order_id=shipment.order_id,
            dedup_key=f"print:{shipment.order_id}",
        )
        return True
    return False


class PreparationService:
    def __init__(self, carrier: CarrierPort, printer: PrinterPort) -> None:
        self._carrier = carrier
        self._printer = printer

    async def book_carrier(self, session: AsyncSession, order_id: uuid.UUID, now: datetime) -> None:
        order = await get_order_full(session, order_id)
        shipment = await session.scalar(select(Shipment).where(Shipment.order_id == order_id))
        if shipment is None or shipment.label_data is not None or order.status is OrderStatus.ZRUSENA:
            return
        # The carrier is called before any order lock is taken.
        booking = await self._carrier.book_shipment(
            BookingRequest(
                carrier=order.carrier_code,
                reference=order.order_number,
                recipient_name=f"{order.customer.first_name} {order.customer.last_name}",
                phone=order.customer.phone,
                address=order.shipping_address,
                weight_g=sum(item.quantity * item.product.weight_g for item in order.items),
                cod_amount=shipment.cod_amount,
            )
        )
        order = await lock_order(session, order_id)
        shipment = await lock_shipment(session, order_id)
        shipment.tracking_number = booking.tracking_number
        shipment.label_data = booking.label_data
        shipment.label_format = booking.label_format
        audit.record(
            session,
            SYSTEM,
            "Order",
            order_id,
            "CARRIER_BOOKED",
            new={"tracking_number": booking.tracking_number, "carrier": order.carrier_code.value},
        )
        await join_if_ready(session, shipment, now)

    async def print_label(
        self, session: AsyncSession, order_id: uuid.UUID, now: datetime, *, reprint: bool
    ) -> None:
        shipment = await session.scalar(select(Shipment).where(Shipment.order_id == order_id))
        if shipment is None or shipment.label_data is None or shipment.tracking_number is None:
            return
        if shipment.label_printed and not reprint:
            return
        await self._printer.print_label(
            shipment.tracking_number, shipment.label_data, shipment.label_format or "PDF"
        )
        order = await lock_order(session, order_id)
        shipment = await lock_shipment(session, order_id)
        if shipment.label_printed:
            return
        shipment.label_printed = True
        shipment.status = ShipmentStatus.PRIPRAVENA
        transition(session, order, OrderStatus.PRIPRAVENA, SYSTEM)
        await notify(session, order_id, TemplateCode.SHIPMENT_TRACKING, now)
