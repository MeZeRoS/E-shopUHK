"""T10, T11, T13, T15: picking, packing, carrier handover and returns (UC-02..UC-05)."""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Order, OrderItem, Shipment
from app.db.repositories import audit, jobs, stock
from app.db.repositories.audit import Actor
from app.db.repositories.orders import get_items, lock_customer, lock_order, lock_shipment
from app.domain.enums import (
    CarrierCode,
    ExceptionType,
    JobType,
    OrderStatus,
    PackagingType,
    PaymentMethod,
    ReservationStatus,
    ShipmentStatus,
)
from app.domain.exceptions import (
    ConflictError,
    NotFoundError,
    QuantityExceededError,
    ValidationFailedError,
    WeightDeviationError,
    WrongCarrierError,
    WrongEanError,
)
from app.services.lifecycle import open_exception, transition
from app.services.preparation import join_if_ready


def require_status(order: Order, expected: OrderStatus) -> None:
    if order.status is not expected:
        raise ConflictError(f"Order {order.order_number} is in state {order.status}, expected {expected}")


def expected_weight(items: Sequence[OrderItem]) -> int:
    return sum(item.quantity * item.product.weight_g for item in items)


def deviates(entered: int, expected: int) -> bool:
    """More than 20 % off, in whole numbers so that exactly 20 % passes."""
    return abs(entered - expected) * 100 > expected * 20


class PickingService:
    async def scan(self, session: AsyncSession, order_id: uuid.UUID, ean: str) -> None:
        order = await lock_order(session, order_id)
        require_status(order, OrderStatus.V_PRIPRAVE)
        item = next((i for i in await get_items(session, order_id) if i.product.ean == ean), None)
        if item is None:
            raise WrongEanError("The scanned item is not part of this order")
        if item.scanned_quantity >= item.quantity:
            raise QuantityExceededError("The required quantity was already scanned")
        item.scanned_quantity += 1

    async def complete(self, session: AsyncSession, order_id: uuid.UUID, actor: Actor) -> None:
        order = await lock_order(session, order_id)
        require_status(order, OrderStatus.V_PRIPRAVE)
        if any(item.scanned_quantity != item.quantity for item in await get_items(session, order_id)):
            raise ConflictError("Not all items were scanned")
        transition(session, order, OrderStatus.VYCHYSTANO, actor)

    async def report_missing(
        self, session: AsyncSession, order_id: uuid.UUID, item_id: uuid.UUID, actor: Actor, now: datetime
    ) -> None:
        order = await lock_order(session, order_id)
        require_status(order, OrderStatus.V_PRIPRAVE)
        item = next((i for i in await get_items(session, order_id) if i.id == item_id), None)
        if item is None:
            raise NotFoundError("Order item not found")
        transition(session, order, OrderStatus.VYJIMKA, actor, {"missing_sku": item.product.sku})
        await open_exception(session, order.id, ExceptionType.CHYBI_ZBOZI, now, actor)


class PackingService:
    async def pack(
        self,
        session: AsyncSession,
        order_id: uuid.UUID,
        packaging: PackagingType,
        weight_g: int,
        confirm_deviation: bool,
        actor: Actor,
        now: datetime,
    ) -> None:
        order = await lock_order(session, order_id)
        require_status(order, OrderStatus.VYCHYSTANO)
        shipment = await lock_shipment(session, order_id)
        if shipment.status is not ShipmentStatus.OBJEDNANA:
            raise ConflictError("The order is already packed")
        expected = expected_weight(await get_items(session, order_id))
        deviation = deviates(weight_g, expected)
        if deviation and not confirm_deviation:
            raise WeightDeviationError(f"Weight {weight_g} g differs from the expected {expected} g")
        shipment.packaging_type = packaging
        shipment.weight_g = weight_g
        shipment.status = ShipmentStatus.ZABALENA
        audit.record(
            session,
            actor,
            "Order",
            order_id,
            "PACKED",
            new={
                "packaging_type": packaging.value,
                "weight_g": weight_g,
                "expected_weight_g": expected,
                "deviation_confirmed": deviation,
            },
        )
        await join_if_ready(session, shipment, now)

    async def reprint(self, session: AsyncSession, order_id: uuid.UUID, actor: Actor, now: datetime) -> None:
        await lock_order(session, order_id)
        shipment = await lock_shipment(session, order_id)
        if shipment.label_printed:
            await jobs.enqueue(
                session, JobType.PRINT_LABEL, now, order_id=order_id, payload={"reprint": True}
            )
        elif not await jobs.requeue_failed(session, order_id, now, JobType.PRINT_LABEL):
            raise ConflictError("The label has not been printed yet")
        audit.record(session, actor, "Order", order_id, "LABEL_REPRINT_REQUESTED")


class HandoverService:
    async def check_parcel(
        self, session: AsyncSession, carrier: CarrierCode, tracking_number: str
    ) -> Shipment:
        shipment = await session.scalar(select(Shipment).where(Shipment.tracking_number == tracking_number))
        if shipment is None:
            raise NotFoundError("Parcel not found")
        if shipment.carrier_code is not carrier:
            raise WrongCarrierError(f"The parcel belongs to {shipment.carrier_code}")
        if shipment.status is not ShipmentStatus.PRIPRAVENA:
            raise ConflictError("The parcel is not ready for handover")
        return shipment

    async def confirm(
        self,
        session: AsyncSession,
        carrier: CarrierCode,
        tracking_numbers: Sequence[str],
        actor: Actor,
        now: datetime,
    ) -> uuid.UUID:
        order_ids = {
            (await self.check_parcel(session, carrier, number)).order_id for number in tracking_numbers
        }
        if not order_ids:
            raise ValidationFailedError("Scan at least one parcel", field="trackingNumbers")
        protocol_id = uuid.uuid4()
        for order_id in sorted(order_ids):
            order = await lock_order(session, order_id)
            shipment = await lock_shipment(session, order_id)
            transition(session, order, OrderStatus.PREDANA_DOPRAVCI, actor, {"protocol_id": str(protocol_id)})
            shipment.status = ShipmentStatus.PREDANA
            shipment.handed_over_at = now
            shipment.handover_protocol_id = protocol_id
        return protocol_id


@dataclass(frozen=True)
class Inspection:
    undamaged: int
    damaged: int


class ReturnService:
    async def find(self, session: AsyncSession, code: str) -> uuid.UUID:
        order_id = await session.scalar(
            select(Order.id)
            .join(Shipment, Shipment.order_id == Order.id)
            .where((Shipment.tracking_number == code) | (Order.order_number == code))
        )
        if order_id is None:
            raise NotFoundError("Parcel not found")
        return order_id

    async def manual_intake(self, session: AsyncSession, order_id: uuid.UUID, actor: Actor) -> None:
        """UC-05 alt 2a: the parcel is back before the carrier's webhook."""
        order = await lock_order(session, order_id)
        require_status(order, OrderStatus.PREDANA_DOPRAVCI)
        shipment = await lock_shipment(session, order_id)
        audit.record(
            session,
            actor,
            "Order",
            order_id,
            "MANUAL_RETURN_INTAKE",
            new={"tracking_number": shipment.tracking_number},
        )
        shipment.status = ShipmentStatus.VRACENA
        transition(session, order, OrderStatus.VRACENA, actor)

    async def inspect(
        self,
        session: AsyncSession,
        order_id: uuid.UUID,
        results: Mapping[uuid.UUID, Inspection],
        actor: Actor,
    ) -> None:
        order = await lock_order(session, order_id)
        require_status(order, OrderStatus.VRACENA)
        items = await get_items(session, order_id)
        if set(results) != {item.id for item in items} or any(
            results[item.id].undamaged + results[item.id].damaged != item.quantity for item in items
        ):
            raise ValidationFailedError("Inspect the full quantity of every item", field="items")
        if order.payment_method is PaymentMethod.DOBIRKA:
            customer = await lock_customer(session, order.customer_id)
            customer.unclaimed_cod_12m_count += 1
        damaged = {item.product_id: results[item.id].damaged for item in items if results[item.id].damaged}
        await stock.close_reservations(session, order_id, ReservationStatus.UVOLNENA, damaged)
        for item in items:
            if quantity := damaged.get(item.product_id):
                audit.record(
                    session,
                    actor,
                    "StockItem",
                    item.product_id,
                    "DAMAGE_WRITE_OFF",
                    new={"sku": item.product.sku, "quantity": quantity, "order_id": str(order_id)},
                )
        transition(session, order, OrderStatus.NEDORUCENA, actor)
