"""Order loading and locking.

Lock order everywhere: order -> shipment -> customer -> sequence -> stock (by product_id).
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload

from app.db.models import Customer, Order, OrderItem, Shipment
from app.domain.exceptions import NotFoundError


async def lock_order(session: AsyncSession, order_id: uuid.UUID) -> Order:
    order = await session.scalar(
        select(Order).where(Order.id == order_id).with_for_update().execution_options(populate_existing=True)
    )
    if order is None:
        raise NotFoundError("Order not found")
    return order


async def lock_shipment(session: AsyncSession, order_id: uuid.UUID) -> Shipment:
    shipment = await session.scalar(
        select(Shipment)
        .where(Shipment.order_id == order_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if shipment is None:
        raise NotFoundError("Shipment not found")
    return shipment


async def lock_customer(session: AsyncSession, customer_id: uuid.UUID) -> Customer:
    customer = await session.scalar(
        select(Customer)
        .where(Customer.id == customer_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if customer is None:
        raise NotFoundError("Customer not found")
    return customer


async def get_order_full(session: AsyncSession, order_id: uuid.UUID) -> Order:
    """Order with customer, items and products, without locking."""
    order = await session.scalar(
        select(Order)
        .where(Order.id == order_id)
        .options(joinedload(Order.customer), selectinload(Order.items).joinedload(OrderItem.product))
        .execution_options(populate_existing=True)
    )
    if order is None:
        raise NotFoundError("Order not found")
    return order


async def get_items(session: AsyncSession, order_id: uuid.UUID) -> list[OrderItem]:
    return list(
        await session.scalars(
            select(OrderItem).where(OrderItem.order_id == order_id).options(joinedload(OrderItem.product))
        )
    )
