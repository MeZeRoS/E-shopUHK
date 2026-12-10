"""Races on the G05 join, timers and throughput."""

import asyncio
import time
from datetime import timedelta

from sqlalchemy import select

from app.clock import utcnow
from app.db.models import Notification, Payment
from app.domain.enums import JobType, OrderStatus, PaymentStatus, Role, TemplateCode
from app.services.triage import OrderTriageService
from tests.support import order_payload


async def test_g05_join_when_label_and_packing_finish_together(hub):
    """Whichever branch is second must print, and exactly once."""
    await hub.add_product("A", 100)
    worker = await hub.sign_in(Role.SKLADNIK)
    orders = [await hub.prepared_order([("A", 1, "10.00")]) for _ in range(15)]
    for order in orders:
        await hub.pick(worker, order)
    now = utcnow() + timedelta(seconds=1)
    await asyncio.gather(hub.worker.run_due_jobs(now), *(hub.pack(worker, order) for order in orders))
    await hub.run(timedelta(seconds=3))
    assert len(await hub.jobs(JobType.PRINT_LABEL)) == 15
    assert len(hub.ports.prints) == len(set(hub.ports.prints)) == 15
    for order in orders:
        assert (await hub.order(order.id)).status is OrderStatus.PRIPRAVENA
    mails = await hub.all(
        select(Notification).where(Notification.template_code == TemplateCode.SHIPMENT_TRACKING)
    )
    assert len(mails) == 15


async def test_payment_racing_its_timeout(hub):
    """Either the payment wins and the order continues, or it is refunded. Never both, never neither."""
    product = await hub.add_product("A", 100)
    orders = [await hub.create_order([("A", 1, "10.00")]) for _ in range(20)]
    late = utcnow() + timedelta(minutes=31)
    await asyncio.gather(hub.worker.run_due_jobs(late), *(hub.pay(order, "10.00") for order in orders))
    await hub.run(timedelta(minutes=32))
    active = 0
    for order in orders:
        status = (await hub.order(order.id)).status
        payment = await hub.one(select(Payment).where(Payment.order_id == order.id))
        if status is OrderStatus.ZRUSENA:
            assert payment.status is PaymentStatus.REFUNDOVANA
        else:
            assert (status, payment.status) == (OrderStatus.V_PRIPRAVE, PaymentStatus.PRIJATA)
            active += 1
    assert await hub.stock(product) == (100, active)


async def test_nfr_01_hundred_orders_per_minute(hub, monkeypatch):
    """100 orders in 12 s, five times the required rate, each measured end to end."""
    await hub.add_product("A", 1000)
    risk_times: list[float] = []
    original = OrderTriageService.evaluate

    async def timed(self, *args):
        start = time.perf_counter()
        try:
            return await original(self, *args)
        finally:
            risk_times.append(time.perf_counter() - start)

    monkeypatch.setattr(OrderTriageService, "evaluate", timed)

    async def send(index: int) -> float:
        await asyncio.sleep(index * 0.12)
        payload = order_payload([("A", 1, "100.00")], paymentMethod="DOBIRKA")
        start = time.perf_counter()
        assert (await hub.post_order(payload)).status_code == 201
        return time.perf_counter() - start

    intake_times = sorted(await asyncio.gather(*(send(index) for index in range(100))))
    assert len(risk_times) == 100
    assert intake_times[94] < 1
    assert sorted(risk_times)[94] < 2
