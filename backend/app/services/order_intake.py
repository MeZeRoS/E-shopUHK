"""E01, T01, T02, G02: order intake with atomic stock reservation (FR-01..FR-04)."""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Customer, Order, OrderItem, Product
from app.db.repositories import audit, jobs, stock
from app.db.repositories.audit import SYSTEM
from app.db.repositories.runtime_config import load_config
from app.db.repositories.sequences import next_order_number
from app.domain.enums import (
    CancelReason,
    CarrierCode,
    JobType,
    OrderStatus,
    PaymentMethod,
    TemplateCode,
)
from app.domain.exceptions import ValidationFailedError
from app.services.lifecycle import cancel_order, transition
from app.services.triage import OrderTriageService

MAX_TOTAL = Decimal("99999999.99")


@dataclass(frozen=True)
class NewOrderItem:
    sku: str
    quantity: int
    unit_price: Decimal


@dataclass(frozen=True)
class NewOrder:
    eshop_order_id: str
    payment_method: PaymentMethod
    carrier_code: CarrierCode
    is_limited_drop: bool
    email: str
    phone: str
    first_name: str
    last_name: str
    shipping_address: dict[str, str]
    billing_address: dict[str, str]
    items: tuple[NewOrderItem, ...]


class OrderIntakeService:
    def __init__(self, triage: OrderTriageService) -> None:
        self._triage = triage

    async def create(self, session: AsyncSession, data: NewOrder, now: datetime) -> tuple[Order, bool]:
        """Return the order and whether it was created by this call."""
        # Serializes repeated deliveries of the same e-shop order.
        await session.execute(
            select(func.pg_advisory_xact_lock(func.hashtextextended(data.eshop_order_id, 0)))
        )
        existing = await session.scalar(select(Order).where(Order.eshop_order_id == data.eshop_order_id))
        if existing is not None:
            return existing, False

        products = await self._resolve_products(session, data.items)
        total = sum((item.unit_price * item.quantity for item in data.items), Decimal(0))
        if not 0 < total <= MAX_TOTAL:
            raise ValidationFailedError("Order total is out of range", field="items")

        order = Order(
            id=uuid.uuid4(),
            customer_id=await self._upsert_customer(session, data, now),
            order_number=await next_order_number(session, now),
            eshop_order_id=data.eshop_order_id,
            status=OrderStatus.NOVA,
            payment_method=data.payment_method,
            total_amount=total,
            shipping_address=data.shipping_address,
            billing_address=data.billing_address,
            carrier_code=data.carrier_code,
            is_limited_drop=data.is_limited_drop,
            created_at=now,
        )
        session.add(order)
        await session.flush()
        for item in data.items:
            session.add(
                OrderItem(
                    order_id=order.id,
                    product_id=products[item.sku].id,
                    quantity=item.quantity,
                    unit_price=item.unit_price,
                )
            )
        audit.record(session, SYSTEM, "Order", order.id, "CREATED", new={"status": OrderStatus.NOVA.value})

        quantities = {products[item.sku].id: item.quantity for item in data.items}
        missing = await stock.reserve_all_or_nothing(session, order.id, quantities)
        if missing:
            names = sorted(product.name for product in products.values() if product.id in missing)
            await cancel_order(
                session,
                order,
                CancelReason.NEDOSTUPNOST,
                TemplateCode.CANCEL_OUT_OF_STOCK,
                now,
                SYSTEM,
                {"unavailable": names},
            )
            return order, True

        transition(session, order, OrderStatus.REZERVOVANA, SYSTEM)
        if order.payment_method is PaymentMethod.ONLINE:
            transition(session, order, OrderStatus.CEKA_NA_PLATBU, SYSTEM)
            config = await load_config(session)
            await jobs.enqueue(
                session,
                JobType.TM01_PAYMENT_TIMEOUT,
                now + timedelta(minutes=config.tm01_minutes),
                order_id=order.id,
                dedup_key=f"TM01:{order.id}",
            )
        else:
            await self._triage.evaluate(session, order, now)
        return order, True

    @staticmethod
    async def _resolve_products(session: AsyncSession, items: tuple[NewOrderItem, ...]) -> dict[str, Product]:
        rows = await session.scalars(
            select(Product).where(Product.sku.in_([item.sku for item in items]), Product.is_active)
        )
        products = {product.sku: product for product in rows}
        for index, item in enumerate(items):
            if item.sku not in products:
                raise ValidationFailedError(f"Unknown SKU '{item.sku}'", field=f"items.{index}.sku")
        return products

    @staticmethod
    async def _upsert_customer(session: AsyncSession, data: NewOrder, now: datetime) -> uuid.UUID:
        contact = {
            "phone": data.phone,
            "first_name": data.first_name,
            "last_name": data.last_name,
            "last_order_at": now,
        }
        statement = (
            insert(Customer)
            .values(id=uuid.uuid4(), email=data.email, created_at=now, **contact)
            .on_conflict_do_update(index_elements=[Customer.email], set_=contact)
            .returning(Customer.id)
        )
        return (await session.execute(statement)).scalar_one()
