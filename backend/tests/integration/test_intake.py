"""Phases 0-2: health, schema guarantees, order intake and reservation."""

import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.clock import utcnow
from app.db.models import AuditLog, Customer, Order, Reservation, StockItem
from app.db.repositories.sequences import next_invoice_number, next_order_number
from app.domain.enums import CancelReason, JobStatus, JobType, OrderStatus, ReservationStatus
from tests.support import order_payload


async def test_nfr_03_health(hub):
    live = await hub.client.get("/api/health/live")
    assert live.status_code == 200
    assert live.headers["X-Frame-Options"] == "DENY"
    assert live.headers["X-Content-Type-Options"] == "nosniff"
    assert (await hub.client.get("/api/health/ready")).json() == {"status": "ok"}


async def test_unknown_route_is_a_problem_document(hub):
    response = await hub.client.get("/api/nothing")
    assert response.status_code == 404
    assert response.headers["content-type"] == "application/problem+json"


@pytest.mark.parametrize("statement", [update(AuditLog).values(action="X"), delete(AuditLog)])
async def test_nfr_10_audit_is_immutable(hub, statement):
    await hub.add_product("A", 5)
    await hub.create_order([("A", 1, "100.00")])
    with pytest.raises(DBAPIError, match="immutable"):
        async with hub.sessions.begin() as session:
            await session.execute(statement)


async def test_stock_constraint_rejects_overbooking(hub):
    await hub.add_product("A", 5)
    with pytest.raises(IntegrityError):
        async with hub.sessions.begin() as session:
            await session.execute(update(StockItem).values(reserved=6))


async def test_concurrent_sequences_are_unique_and_gapless(hub):
    now = utcnow()

    async def take(fail: bool) -> str | None:
        try:
            async with hub.sessions.begin() as session:
                number = await next_order_number(session, now)
                if fail:
                    raise RuntimeError
                return number
        except RuntimeError:
            return None

    numbers = await asyncio.gather(*(take(index % 5 == 0) for index in range(50)))
    taken = sorted(number for number in numbers if number)
    assert [int(number.split("-")[1]) for number in taken] == list(range(1, 41))
    assert len(taken[0]) == 11
    async with hub.sessions.begin() as session:
        invoice = await next_invoice_number(session, now)
    assert invoice.startswith("FV") and len(invoice) == 11


async def test_ac_01_1_valid_order(hub):
    await hub.add_product("A", 5)
    await hub.add_product("B", 5)
    response = await hub.post_order(order_payload([("A", 1, "1290.00"), ("B", 2, "590.00")]))
    assert response.status_code == 201
    order = await hub.order(response.json()["orderId"])
    assert str(order.total_amount) == "2470.00"
    logs = await hub.all(
        select(AuditLog).where(AuditLog.entity_id == str(order.id)).order_by(AuditLog.occurred_at)
    )
    assert logs[0].action == "CREATED"
    assert logs[0].new_value == {"status": "NOVA"}
    assert [log.new_value["status"] for log in logs] == ["NOVA", "REZERVOVANA", "CEKA_NA_PLATBU"]


async def test_ac_01_2_missing_email(hub):
    await hub.add_product("A", 5)
    payload = order_payload([("A", 1, "100.00")])
    del payload["customer"]["email"]
    response = await hub.post_order(payload)
    assert response.status_code == 422
    assert response.json()["errors"][0]["field"] == "customer.email"
    assert await hub.all(select(Order)) == []


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"items": []}, "items"),
        ({"items": [{"sku": "NOPE", "quantity": 1, "unitPrice": "1.00"}]}, "items.0.sku"),
        ({"items": [{"sku": "A", "quantity": 0, "unitPrice": "1.00"}]}, "items.0.quantity"),
        ({"items": [{"sku": "A", "quantity": 1, "unitPrice": "0.00"}]}, "items"),
        ({"paymentMethod": "CASH"}, "paymentMethod"),
        ({"unexpected": 1}, "unexpected"),
    ],
)
async def test_invalid_orders_name_the_field(hub, change, field):
    await hub.add_product("A", 5)
    response = await hub.post_order(order_payload([("A", 1, "100.00")]) | change)
    assert response.status_code == 422
    assert response.json()["errors"][0]["field"] == field
    assert await hub.all(select(Customer)) == []


async def test_api_key_is_required(hub):
    payload = order_payload([("A", 1, "100.00")])
    assert (await hub.post_order(payload, key="wrong-key")).status_code == 401
    assert (await hub.client.post("/api/orders", json=payload)).status_code == 401


async def test_nfr_04_intake_is_idempotent(hub):
    product = await hub.add_product("A", 10)
    payload = order_payload([("A", 2, "100.00")])
    responses = await asyncio.gather(*(hub.post_order(payload) for _ in range(3)))
    assert sorted(r.status_code for r in responses) == [200, 200, 201]
    assert len({r.json()["orderId"] for r in responses}) == 1
    assert await hub.stock(product) == (10, 2)
    assert len(await hub.all(select(Order))) == 1


async def test_ac_02_1_reservation(hub):
    product = await hub.add_product("A", 5)
    order = await hub.create_order([("A", 2, "100.00")])
    assert await hub.stock(product) == (5, 2)
    reservation = await hub.one(select(Reservation).where(Reservation.order_id == order.id))
    assert (reservation.quantity, reservation.status) == (2, ReservationStatus.AKTIVNI)
    statuses = await hub.all(select(AuditLog.new_value["status"].astext))
    assert "REZERVOVANA" in statuses


async def test_ac_02_2_two_orders_compete(hub):
    product = await hub.add_product("A", 5)
    orders = await asyncio.gather(*(hub.create_order([("A", 3, "100.00")]) for _ in range(2)))
    assert sorted(order.status for order in orders) == [OrderStatus.CEKA_NA_PLATBU, OrderStatus.ZRUSENA]
    canceled = next(order for order in orders if order.status is OrderStatus.ZRUSENA)
    assert canceled.cancel_reason is CancelReason.NEDOSTUPNOST
    assert await hub.stock(product) == (5, 3)


async def test_ac_03_1_all_or_nothing(hub):
    available = await hub.add_product("A", 5, name="Tričko A")
    await hub.add_product("B", 0, name="Mikina B")
    order = await hub.create_order([("A", 1, "100.00"), ("B", 1, "100.00")])
    assert (order.status, order.cancel_reason) == (OrderStatus.ZRUSENA, CancelReason.NEDOSTUPNOST)
    assert await hub.stock(available) == (5, 0)
    assert await hub.all(select(Reservation)) == []
    await hub.run()
    (message,) = hub.ports.messages
    assert "Mikina B" in message.body
    assert "Tričko A" not in message.body


async def test_ac_04_1_online_order_waits_for_payment(hub):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "100.00")])
    assert order.status is OrderStatus.CEKA_NA_PLATBU
    (timer,) = await hub.jobs(JobType.TM01_PAYMENT_TIMEOUT)
    assert timer.status is JobStatus.PENDING
    assert timer.run_at - order.created_at == timedelta(minutes=30)


async def test_nfr_02_fifty_concurrent_orders(hub):
    """Overlapping carts in opposite item order must neither oversell nor deadlock."""
    first, second = await hub.add_product("A", 20), await hub.add_product("B", 20)
    carts = [[("A", 1, "10.00"), ("B", 1, "10.00")], [("B", 1, "10.00"), ("A", 1, "10.00")]]
    orders = await asyncio.gather(*(hub.create_order(carts[index % 2]) for index in range(50)))
    reserved = [order for order in orders if order.status is OrderStatus.CEKA_NA_PLATBU]
    assert len(reserved) == 20
    assert await hub.stock(first) == (20, 20)
    assert await hub.stock(second) == (20, 20)
    async with hub.sessions() as session:
        assert await session.scalar(select(func.sum(Reservation.quantity))) == 40
