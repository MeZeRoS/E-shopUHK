"""Stock changes. Rows are always locked in ascending product_id order, so carts cannot deadlock."""

import uuid
from collections.abc import Mapping

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Reservation, StockItem
from app.domain.enums import ReservationStatus


async def lock_stock(session: AsyncSession, product_ids: set[uuid.UUID]) -> dict[uuid.UUID, StockItem]:
    rows = await session.scalars(
        select(StockItem)
        .where(StockItem.product_id.in_(product_ids))
        .order_by(StockItem.product_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return {row.product_id: row for row in rows}


async def reserve_all_or_nothing(
    session: AsyncSession, order_id: uuid.UUID, quantities: Mapping[uuid.UUID, int]
) -> list[uuid.UUID]:
    """Reserve every item, or change nothing and return the unavailable product ids."""
    stock = await lock_stock(session, set(quantities))
    missing = [
        product_id
        for product_id, quantity in quantities.items()
        if product_id not in stock or stock[product_id].available < quantity
    ]
    if missing:
        return missing
    for product_id, quantity in quantities.items():
        stock[product_id].reserved += quantity
        stock[product_id].version += 1
        session.add(
            Reservation(
                order_id=order_id,
                product_id=product_id,
                quantity=quantity,
                status=ReservationStatus.AKTIVNI,
            )
        )
    return []


async def close_reservations(
    session: AsyncSession,
    order_id: uuid.UUID,
    result: ReservationStatus,
    write_off: Mapping[uuid.UUID, int] | None = None,
) -> None:
    """End active reservations.

    SPLNENA removes the goods from stock. UVOLNENA returns them to free stock,
    except for the damaged quantities in `write_off`.
    """
    reservations = list(
        await session.scalars(
            select(Reservation).where(
                Reservation.order_id == order_id, Reservation.status == ReservationStatus.AKTIVNI
            )
        )
    )
    stock = await lock_stock(session, {r.product_id for r in reservations})
    for reservation in reservations:
        item = stock[reservation.product_id]
        item.reserved -= reservation.quantity
        if result is ReservationStatus.SPLNENA:
            item.on_hand -= reservation.quantity
        elif write_off:
            item.on_hand -= write_off.get(reservation.product_id, 0)
        item.version += 1
        reservation.status = result
