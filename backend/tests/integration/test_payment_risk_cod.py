"""Phase 3: payments, risk routing, COD confirmation, timers and retries."""

import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from app.clock import utcnow
from app.db.models import (
    AuditLog,
    CodVerification,
    Notification,
    OrderException,
    Payment,
    Reservation,
    RiskAssessment,
    RiskRule,
    ScheduledJob,
    Shipment,
)
from app.db.repositories import jobs
from app.domain.enums import (
    CancelReason,
    CodStatus,
    ExceptionType,
    JobStatus,
    JobType,
    NotificationChannel,
    NotificationStatus,
    OrderStatus,
    PaymentStatus,
    ReservationStatus,
    RoutingPath,
)
from app.ports.interfaces import IntegrationError
from app.services.cod_verification import hash_token
from app.worker import Worker
from tests.support import unavailable


async def cod_order(hub, **overrides):
    """A COD order scoring 45: new customer, COD, 3 200 CZK."""
    product = await hub.add_product("A", 10)
    order = await hub.create_order([("A", 2, "1600.00")], paymentMethod="DOBIRKA", **overrides)
    return product, order


async def test_ac_05_1_valid_payment(hub):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "890.00")])
    response = await hub.pay(order, "890.00")
    assert response.json() == {"processed": True}
    payment = await hub.one(select(Payment))
    assert payment.status is PaymentStatus.PRIJATA
    (timer,) = await hub.jobs(JobType.TM01_PAYMENT_TIMEOUT)
    assert timer.status is JobStatus.CANCELLED
    assert (await hub.one(select(RiskAssessment))).order_id == order.id


async def test_ac_05_2_amount_mismatch(hub):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "890.00")])
    assert (await hub.pay(order, "500.00")).status_code == 200
    assert (await hub.one(select(Payment))).status is PaymentStatus.NESOULAD
    assert (await hub.order(order.id)).status is OrderStatus.VYJIMKA
    assert (await hub.one(select(OrderException))).exception_type is ExceptionType.PLATBA_NESOULAD


@pytest.mark.parametrize("options", [{"signature": "sha256=" + "0" * 64}, {"age": 301}, {"age": -400}])
async def test_payment_webhook_rejects_bad_signature_and_stale_timestamp(hub, options):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "890.00")])
    assert (await hub.pay(order, "890.00", **options)).status_code == 401
    assert await hub.all(select(Payment)) == []
    assert (await hub.order(order.id)).status is OrderStatus.CEKA_NA_PLATBU


async def test_nfr_04_payment_webhook_is_idempotent(hub):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "890.00")])
    responses = await asyncio.gather(*(hub.pay(order, "890.00", "PAY-1") for _ in range(3)))
    assert [r.status_code for r in responses] == [200, 200, 200]
    assert sum(r.json()["processed"] for r in responses) == 1
    assert len(await hub.all(select(Payment))) == 1
    assert len(await hub.all(select(Shipment))) == 1


async def test_second_payment_is_refunded(hub):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "890.00")])
    await hub.pay(order, "890.00", "PAY-1")
    await hub.pay(order, "890.00", "PAY-2")
    await hub.run()
    assert [external_id for external_id, _ in hub.ports.refunds] == ["PAY-2"]


async def test_ac_06_1_payment_timeout(hub):
    product = await hub.add_product("A", 5)
    order = await hub.create_order([("A", 2, "100.00")])
    await hub.run(timedelta(minutes=29))
    assert (await hub.order(order.id)).status is OrderStatus.CEKA_NA_PLATBU
    await hub.run(timedelta(minutes=31))
    order = await hub.order(order.id)
    assert (order.status, order.cancel_reason) == (OrderStatus.ZRUSENA, CancelReason.NEZAPLACENO)
    assert await hub.stock(product) == (5, 0)
    assert (await hub.one(select(Reservation))).status is ReservationStatus.UVOLNENA
    assert "nepřijali jsme platbu" in hub.ports.subjects()[0]


async def test_ac_07_1_late_payment_is_refunded(hub):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "100.00")])
    await hub.run(timedelta(minutes=31))
    assert (await hub.pay(order, "100.00", "LATE")).status_code == 200
    await hub.run()
    assert hub.ports.refunds[0][0] == "LATE"
    assert (await hub.one(select(Payment))).status is PaymentStatus.REFUNDOVANA
    assert (await hub.order(order.id)).status is OrderStatus.ZRUSENA


async def test_ac_08_1_assessment_is_stored(hub):
    _, order = await cod_order(hub)
    assessment = await hub.one(select(RiskAssessment).where(RiskAssessment.order_id == order.id))
    assert assessment.score == 45
    assert [(r["code"], r["points"]) for r in assessment.applied_rules] == [
        ("R1", 20),
        ("R2a", 15),
        ("R3", 10),
    ]


async def set_points(hub, points):
    """Make R3 (COD) or R1 (new customer) alone decide the score."""
    async with hub.sessions.begin() as session:
        await session.execute(update(RiskRule).values(is_active=False))
        await session.execute(
            update(RiskRule).where(RiskRule.code == "R1").values(is_active=True, points=points)
        )


@pytest.mark.parametrize(
    ("points", "method", "path", "status"),
    [
        (39, "DOBIRKA", RoutingPath.STP, OrderStatus.V_PRIPRAVE),
        (55, "DOBIRKA", RoutingPath.SMS, OrderStatus.CEKA_NA_OVERENI_COD),
        (55, "ONLINE", RoutingPath.STP, OrderStatus.V_PRIPRAVE),
        (70, "ONLINE", RoutingPath.VYJIMKA, OrderStatus.VYJIMKA),
        (70, "DOBIRKA", RoutingPath.VYJIMKA, OrderStatus.VYJIMKA),
    ],
)
async def test_ac_09_routing(hub, points, method, path, status):
    await set_points(hub, points)
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "100.00")], paymentMethod=method)
    if method == "ONLINE":
        await hub.pay(order, "100.00")
    order = await hub.order(order.id)
    assert (order.routing_path, order.status) == (path, status)
    if path is RoutingPath.STP:
        statuses = await hub.all(select(AuditLog.new_value["status"].astext))
        assert "SCHVALENA_K_PRIPRAVE" in statuses
    exceptions = await hub.all(select(OrderException.exception_type))
    assert exceptions == ([ExceptionType.RIZIKO] if path is RoutingPath.VYJIMKA else [])


async def test_broken_rule_fails_safe(hub):
    async with hub.sessions.begin() as session:
        await session.execute(update(RiskRule).where(RiskRule.code == "R6").values(parameter=None))
    _, order = await cod_order(hub)
    assert order.status is OrderStatus.VYJIMKA
    assert (await hub.one(select(OrderException))).exception_type is ExceptionType.RIZIKO


async def test_ac_12_1_cod_messages(hub):
    await cod_order(hub)
    verification = await hub.one(select(CodVerification))
    assert verification.status is CodStatus.CEKA
    assert verification.expires_at - verification.sent_at == timedelta(hours=2)
    await hub.run()
    channels = sorted(message.channel for message in hub.ports.messages)
    assert channels == [NotificationChannel.EMAIL, NotificationChannel.SMS]
    token = hub.cod_token()
    assert all(f"http://shop.example/cod/confirm/{token}" in m.body for m in hub.ports.messages)
    assert verification.token_hash == hash_token(token)
    # Neither the token nor its encrypted form stays in the outbox.
    for job in await hub.jobs(JobType.SEND_NOTIFICATION):
        assert "token_enc" not in job.payload
        assert token not in str(job.payload)


async def test_ac_13_1_confirm_token(hub):
    _, order = await cod_order(hub)
    await hub.run()
    url = f"/api/cod/confirm/{hub.cod_token()}"
    for _ in range(3):
        preview = await hub.client.get(url)
        assert preview.status_code == 200
        assert preview.json()["orderNumber"] == order.order_number
        assert preview.json()["amount"] == "3200.00"
    assert (await hub.one(select(CodVerification))).status is CodStatus.CEKA

    results = await asyncio.gather(*(hub.client.post(url) for _ in range(5)))
    assert sorted(r.status_code for r in results) == [200, 410, 410, 410, 410]
    assert (await hub.one(select(CodVerification))).status is CodStatus.POTVRZENO
    assert (await hub.order(order.id)).status is OrderStatus.V_PRIPRAVE
    await hub.run(timedelta(hours=3))
    assert (await hub.order(order.id)).status is OrderStatus.V_PRIPRAVE


async def test_ac_13_2_used_expired_or_unknown_token(hub):
    _, order = await cod_order(hub)
    await hub.run()
    url = f"/api/cod/confirm/{hub.cod_token()}"
    async with hub.sessions.begin() as session:
        await session.execute(update(CodVerification).values(expires_at=utcnow()))
    for response in (
        await hub.client.get(url),
        await hub.client.post(url),
        await hub.client.post("/api/cod/confirm/unknown"),
    ):
        assert response.status_code == 410
        assert response.json()["detail"] == "Odkaz již neplatí"
    assert (await hub.order(order.id)).status is OrderStatus.CEKA_NA_OVERENI_COD


async def test_ac_14_1_cod_timeout(hub):
    product, order = await cod_order(hub)
    assert await hub.stock(product) == (10, 2)
    await hub.run(timedelta(minutes=121))
    order = await hub.order(order.id)
    assert (order.status, order.cancel_reason) == (OrderStatus.ZRUSENA, CancelReason.NEPOTVRZENA_DOBIRKA)
    assert (await hub.one(select(CodVerification))).status is CodStatus.VYPRSELO
    assert await hub.stock(product) == (10, 0)
    assert any("dobírka nebyla potvrzena" in subject for subject in hub.ports.subjects())


async def test_nfr_05_three_retries_then_exception(hub):
    hub.ports.carrier_error = unavailable()
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "100.00")], paymentMethod="DOBIRKA")
    now = utcnow() + timedelta(seconds=1)
    for attempt, delay in enumerate((10, 60, 300), start=1):
        await hub.worker.run_due_jobs(now)
        (job,) = await hub.jobs(JobType.BOOK_CARRIER)
        assert (hub.ports.booking_attempts, job.attempts, job.status) == (attempt, attempt, JobStatus.PENDING)
        assert job.run_at == now + timedelta(seconds=delay)
        await hub.worker.run_due_jobs(job.run_at - timedelta(seconds=1))
        assert hub.ports.booking_attempts == attempt
        now = job.run_at
    assert await hub.all(select(OrderException)) == []
    await hub.worker.run_due_jobs(now)
    assert hub.ports.booking_attempts == 4
    (job,) = await hub.jobs(JobType.BOOK_CARRIER)
    assert job.status is JobStatus.FAILED
    assert (await hub.one(select(OrderException))).exception_type is ExceptionType.INTEGRACE
    assert (await hub.order(order.id)).status is OrderStatus.V_PRIPRAVE


async def test_permanent_error_is_not_retried(hub):
    hub.ports.carrier_error = IntegrationError("HTTP 400", permanent=True)
    await hub.add_product("A", 5)
    await hub.create_order([("A", 1, "100.00")], paymentMethod="DOBIRKA")
    await hub.run()
    assert hub.ports.booking_attempts == 1
    assert (await hub.one(select(OrderException))).exception_type is ExceptionType.INTEGRACE


async def test_ac_33_1_failed_and_sent_notifications_are_logged(hub):
    hub.ports.message_error = unavailable()
    await hub.add_product("A", 0)
    await hub.create_order([("A", 1, "100.00")])
    await hub.run()
    hub.ports.message_error = None
    await hub.run(timedelta(seconds=20))
    log = await hub.all(select(Notification).order_by(Notification.sent_at))
    assert [entry.status for entry in log] == [NotificationStatus.CHYBA, NotificationStatus.ODESLANO]
    assert log[0].error_detail == "HTTP 503"
    assert all(entry.sent_at for entry in log)


@pytest.mark.parametrize(("method", "minutes"), [("ONLINE", 30), ("DOBIRKA", 120)])
async def test_nfr_06_timer_survives_worker_crash(hub, method, minutes):
    await set_points(hub, 55)
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "100.00")], paymentMethod=method)
    await hub.run()
    due = utcnow() + timedelta(minutes=minutes, seconds=1)
    # A worker claims the timer and dies before running it.
    async with hub.sessions.begin() as session:
        assert len(await jobs.claim_due(session, due)) == 1
    restarted = Worker(hub.sessions, hub.app.state.context.services)
    assert await restarted.run_due_jobs(due + timedelta(seconds=5)) == 0
    await restarted.run_due_jobs(due + timedelta(seconds=40))
    assert (await hub.order(order.id)).status is OrderStatus.ZRUSENA


async def test_parallel_workers_run_each_job_once(hub):
    await hub.add_product("A", 0)
    for _ in range(30):
        await hub.create_order([("A", 1, "100.00")])
    now = utcnow() + timedelta(seconds=1)
    workers = [Worker(hub.sessions, hub.app.state.context.services) for _ in range(4)]
    await asyncio.gather(*(worker.run_due_jobs(now) for worker in workers))
    assert len(hub.ports.messages) == 30
    statuses = await hub.all(select(ScheduledJob.status))
    assert set(statuses) == {JobStatus.DONE}


async def test_nfr_03_worker_finishes_its_job_before_stopping(hub, monkeypatch):
    await hub.add_product("A", 5)
    await hub.prepared_order([("A", 1, "10.00")])
    stop, started = asyncio.Event(), asyncio.Event()
    original = hub.ports.book_shipment

    async def slow_booking(request):
        started.set()
        await asyncio.sleep(0.2)
        return await original(request)

    monkeypatch.setattr(hub.ports, "book_shipment", slow_booking)
    running = asyncio.create_task(hub.worker.run_forever(stop))
    await asyncio.wait_for(started.wait(), 5)
    stop.set()
    await asyncio.wait_for(running, 5)
    (job,) = await hub.jobs(JobType.BOOK_CARRIER)
    assert job.status is JobStatus.DONE
