"""Phases 4, 6 and 7: login, roles, exceptions, orders, administration, KPI."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.clock import PRAGUE, utcnow
from app.db.models import AuditLog, OrderException, Payment, RiskAssessment, ScheduledJob, User
from app.db.repositories.audit import SYSTEM
from app.domain.enums import (
    CancelReason,
    ExceptionStatus,
    ExceptionType,
    JobStatus,
    JobType,
    OrderStatus,
    PaymentStatus,
    Role,
    RoutingPath,
)
from app.main import create_app
from app.services.lifecycle import open_exception
from tests.support import PASSWORD, unavailable

OFFICE_PATHS = ["/api/exceptions", "/api/orders", "/api/kpi?dateFrom=2026-01-01&dateTo=2026-01-02"]
ADMIN_PATHS = ["/api/admin/config", "/api/admin/audit"]
WAREHOUSE_PATHS = ["/api/warehouse/picking/next", "/api/warehouse/returns", "/api/warehouse/handover/PPL"]


async def risky_order(hub, *, paid=True, **overrides):
    """Scores 80: new customer, one unclaimed COD, disposable email."""
    if not await hub.all(select(ScheduledJob.id)):
        await hub.add_product("A", 50)
    email = f"risk{utcnow().timestamp()}@tempmail.com"
    await hub.add_customer(email, unclaimed_cod_12m_count=1)
    order = await hub.create_order([("A", 2, "500.00")], customer={"email": email}, **overrides)
    if paid:
        await hub.pay(order, "1000.00")
    return await hub.order(order.id)


async def claim(hub, manager, order):
    item = await hub.exception(order)
    return await manager.post(f"/api/exceptions/{item.id}/claim", {"version": item.version})


# --- NFR-07 ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("role", "allowed", "denied"),
    [
        (Role.SKLADNIK, WAREHOUSE_PATHS, OFFICE_PATHS + ADMIN_PATHS),
        (Role.ORDER_MANAGER, OFFICE_PATHS, WAREHOUSE_PATHS + ADMIN_PATHS),
        (Role.ADMIN, OFFICE_PATHS + ADMIN_PATHS, WAREHOUSE_PATHS),
    ],
)
async def test_nfr_07_roles(hub, role, allowed, denied):
    browser = await hub.sign_in(role)
    for path in allowed:
        assert (await browser.client.get(path)).status_code in (200, 204), path
    for path in denied:
        response = await browser.client.get(path)
        assert (response.status_code, response.json()["code"]) == (403, "forbidden"), path
    for path in allowed + denied:
        assert (await hub.client.get(path)).status_code == 401, path


async def test_every_internal_route_needs_a_session(hub):
    """Guards routes added later: only the listed ones may answer without signing in."""
    public = ("/api/health", "/api/auth/login", "/api/cod/", "/api/webhooks/", "/api/openapi.json")
    blank = "00000000-0000-0000-0000-000000000000"
    checked = 0
    for path, methods in hub.app.openapi()["paths"].items():
        if path.startswith(public):
            continue
        for method in methods:
            url = path.replace("{carrier}", "PPL").replace("{", "").replace("}", "")
            for name in ("order_id", "exception_id", "protocol_id"):
                url = url.replace(name, blank)
            response = await hub.client.request(method, url, json={})
            assert response.status_code in (401, 422), (method, path)
            if response.status_code == 422:
                assert method == "post", (method, path)
            checked += 1
    assert checked > 25


async def test_nfr_07_login_cookie_and_csrf(hub):
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    wrong = await hub.client.post("/api/auth/login", json={"email": manager.user.email, "password": "no"})
    unknown = await hub.client.post("/api/auth/login", json={"email": "x@example.cz", "password": "no"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()

    good = await hub.client.post("/api/auth/login", json={"email": manager.user.email, "password": PASSWORD})
    cookie = good.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    assert (await hub.one(select(User))).password_hash.startswith("$argon2id$")

    del manager.client.headers["X-CSRF-Token"]
    for headers in ({}, {"X-CSRF-Token": "forged"}):
        response = await manager.client.post("/api/auth/logout", headers=headers)
        assert (response.status_code, response.json()["code"]) == (403, "csrf_failed")


async def test_production_cookie_is_secure(hub):
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    hub.app.state.context.settings.cookie_secure = True
    try:
        response = await hub.client.post(
            "/api/auth/login", json={"email": manager.user.email, "password": PASSWORD}
        )
        assert "; secure" in response.headers["set-cookie"].lower()
    finally:
        hub.app.state.context.settings.cookie_secure = False


async def test_deactivated_user_loses_access_at_once(hub):
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    async with hub.sessions.begin() as session:
        await session.execute(update(User).values(is_active=False))
    await manager.get("/api/orders", expect=401)


async def test_login_and_cod_are_rate_limited(hub):
    limited = create_app(hub.settings.model_copy(update={"login_rate_limit": 10, "cod_rate_limit": 20}))
    hub.client._transport.app = limited
    body = {"email": "x@example.cz", "password": "no"}
    codes = [(await hub.client.post("/api/auth/login", json=body)).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]
    codes = [(await hub.client.get("/api/cod/confirm/x")).status_code for _ in range(21)]
    assert codes == [410] * 20 + [429]
    await limited.state.context.sessions.kw["bind"].dispose()


# --- Exceptions (UC-01) -----------------------------------------------------------------


async def test_ac_11_1_and_16_1_detail(hub):
    await hub.add_product("A", 5)
    await hub.add_customer("x@tempmail.com", unclaimed_cod_12m_count=1)
    order = await hub.create_order([("A", 1, "500.00")], customer={"email": "x@tempmail.com"})
    await hub.pay(order, "500.00")
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await manager.get(f"/api/exceptions/{(await hub.exception(order)).id}")
    rules = {rule["code"]: rule["points"] for rule in detail["order"]["risk"]["appliedRules"]}
    assert rules == {"R1": 20, "R4": 35, "R6": 25}
    assert detail["riskScore"] == sum(rules.values()) == 80


async def test_ac_16_1_customer_history(hub):
    await hub.add_product("A", 5)
    await hub.add_customer("h@example.cz", completed_orders_count=3, unclaimed_cod_12m_count=1)
    order = await hub.create_order([("A", 1, "500.00")], customer={"email": "h@example.cz"})
    await hub.pay(order, "1.00")
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await manager.get(f"/api/exceptions/{(await hub.exception(order)).id}")
    assert detail["customerHistory"] == {
        "completedOrders": 3,
        "unclaimedCod12m": 1,
        "isBlacklisted": False,
    }


async def test_ac_15_1_oldest_first(hub):
    newer, older = await risky_order(hub), await risky_order(hub)
    async with hub.sessions.begin() as session:
        for order, hour in ((older, 10), (newer, 11)):
            await session.execute(
                update(OrderException)
                .where(OrderException.order_id == order.id)
                .values(created_at=datetime(2026, 12, 1, hour, tzinfo=UTC))
            )
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    page = await manager.get("/api/exceptions")
    assert [row["orderId"] for row in page["items"]] == [str(older.id), str(newer.id)]
    assert page["total"] == 2


async def test_only_one_manager_can_claim(hub):
    order = await risky_order(hub)
    managers = [await hub.sign_in(Role.ORDER_MANAGER, name) for name in ("Eva", "Petr")]
    item = await hub.exception(order)
    responses = await asyncio.gather(
        *(m.client.post(f"/api/exceptions/{item.id}/claim", json={"version": 1}) for m in managers)
    )
    assert sorted(r.status_code for r in responses) == [200, 409]
    winner = next(m for m, r in zip(managers, responses, strict=True) if r.status_code == 200)
    loser = next(m for m in managers if m is not winner)
    (row,) = (await loser.get("/api/exceptions"))["items"]
    assert (row["status"], row["assigneeName"]) == ("V_RESENI", winner.user.full_name)
    for action, body in (("approve", None), ("release", None), ("reject", {"reason": "x"})):
        await loser.post(f"/api/exceptions/{item.id}/{action}", body, expect=409)
    released = await winner.post(f"/api/exceptions/{item.id}/release")
    assert (released["status"], released["assigneeId"]) == ("OTEVRENA", None)
    await loser.post(f"/api/exceptions/{item.id}/claim", {"version": released["version"]})


async def test_admin_reads_but_does_not_decide(hub):
    order = await risky_order(hub)
    admin = await hub.sign_in(Role.ADMIN)
    item = await hub.exception(order)
    await admin.get(f"/api/exceptions/{item.id}")
    await admin.post(f"/api/exceptions/{item.id}/claim", {"version": 1}, expect=403)


async def test_ac_17_1_contact_log(hub):
    order = await risky_order(hub)
    manager = await hub.sign_in(Role.ORDER_MANAGER, "Eva Nová")
    detail = await claim(hub, manager, order)
    body = {"channel": "PHONE", "outcome": "zákazník potvrdil", "note": "volat po 17h"}
    detail = await manager.post(f"/api/exceptions/{detail['id']}/contacts", body)
    (contact,) = detail["contacts"]
    assert contact["author"] == "Eva Nová"
    assert contact["outcome"] == "zákazník potvrdil"
    assert datetime.fromisoformat(contact["timestamp"]) <= utcnow()


async def test_ac_18_1_approve(hub):
    order = await risky_order(hub)
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await claim(hub, manager, order)
    detail = await manager.post(f"/api/exceptions/{detail['id']}/approve")
    assert detail["status"] == "SCHVALENA"
    assert (await hub.order(order.id)).status is OrderStatus.V_PRIPRAVE
    log = await hub.one(
        select(AuditLog).where(
            AuditLog.entity_id == str(order.id),
            AuditLog.new_value["status"].astext == "SCHVALENA_K_PRIPRAVE",
        )
    )
    assert log.actor_user_id == manager.user.id
    assert log.occurred_at


async def test_ac_19_1_reason_is_mandatory(hub):
    order = await risky_order(hub)
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await claim(hub, manager, order)
    for body in ({}, {"reason": ""}, {"reason": "   "}):
        problem = await manager.post(f"/api/exceptions/{detail['id']}/reject", body, expect=422)
        assert problem["errors"][0]["field"] == "reason"
    assert (await hub.order(order.id)).status is OrderStatus.VYJIMKA


async def test_ac_19_2_reject_paid_order(hub):
    order = await risky_order(hub)
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await claim(hub, manager, order)
    detail = await manager.post(f"/api/exceptions/{detail['id']}/reject", {"reason": "Podvod"})
    assert (detail["status"], detail["rejectionReason"]) == ("ZAMITNUTA", "Podvod")
    await hub.run()
    order = await hub.order(order.id)
    assert (order.status, order.cancel_reason) == (OrderStatus.ZRUSENA, CancelReason.ZAMITNUTO_OM)
    assert (await hub.one(select(Payment))).status is PaymentStatus.REFUNDOVANA
    assert len(hub.ports.refunds) == 1
    assert any(order.order_number in subject for subject in hub.ports.subjects())
    reserved = await manager.get(f"/api/orders/{order.id}")
    assert reserved["cancelReason"] == "ZAMITNUTO_OM"


async def test_mismatched_payment_is_refunded_on_rejection(hub):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "890.00")])
    await hub.pay(order, "500.00", "PART")
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await claim(hub, manager, order)
    await manager.post(f"/api/exceptions/{detail['id']}/reject", {"reason": "Nedoplatek"})
    await hub.run()
    assert [item[0] for item in hub.ports.refunds] == ["PART"]


async def approve(hub, order):
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    path = f"/api/exceptions/{(await hub.exception(order)).id}"
    await manager.post(f"{path}/claim", {"version": 1})
    await manager.post(f"{path}/approve")
    await hub.run()


async def test_second_payment_of_a_risky_order_is_refunded(hub):
    await hub.add_product("A", 5)
    await hub.add_customer("zly@example.cz", is_blacklisted=True)
    order = await hub.create_order([("A", 1, "890.00")], customer={"email": "zly@example.cz"})
    await hub.pay(order, "890.00", "FIRST")
    assert (await hub.order(order.id)).status is OrderStatus.VYJIMKA
    await hub.pay(order, "890.00", "SECOND")
    await approve(hub, order)
    assert [item[0] for item in hub.ports.refunds] == ["SECOND"]


@pytest.mark.parametrize(("second", "refunded"), [("890.00", ["WRONG"]), (None, [])])
async def test_approving_a_mismatch_refunds_only_the_surplus(hub, second, refunded):
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "890.00")])
    await hub.pay(order, "500.00", "WRONG")
    if second:
        await hub.pay(order, second, "RIGHT")
    await approve(hub, order)
    assert [item[0] for item in hub.ports.refunds] == refunded
    assert (await hub.order(order.id)).status is OrderStatus.V_PRIPRAVE


async def test_wrong_cod_amount_reaches_the_manager(hub):
    worker = await hub.sign_in(Role.SKLADNIK)
    await hub.add_product("A", 5)
    order = await hub.handed_over(worker, [("A", 1, "890.00")])
    await hub.carrier_event(order, "DELIVERED", collected="89.00")
    assert (await hub.exception(order)).exception_type is ExceptionType.PLATBA_NESOULAD
    await approve(hub, order)
    assert (await hub.order(order.id)).status is OrderStatus.DORUCENA
    assert (await hub.exception(order)).status is ExceptionStatus.SCHVALENA


async def test_resolving_integration_exception_retries_and_finishes(hub):
    hub.ports.carrier_error = unavailable()
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "100.00")])
    for minutes in (0, 1, 3, 10):
        await hub.run(timedelta(minutes=minutes, seconds=1))
    assert (await hub.exception(order)).exception_type is ExceptionType.INTEGRACE
    worker, manager = await hub.sign_in(Role.SKLADNIK), await hub.sign_in(Role.ORDER_MANAGER)
    # AC-22.2: the warehouse is not blocked in the meantime.
    await hub.pick(worker, order)
    await hub.pack(worker, order)
    detail = await claim(hub, manager, order)
    assert detail["integrationErrors"][0]["jobType"] == "BOOK_CARRIER"
    problem = await manager.post(f"/api/exceptions/{detail['id']}/reject", {"reason": "x"}, expect=409)
    assert problem["code"] == "conflict"
    hub.ports.carrier_error = None
    await manager.post(f"/api/exceptions/{detail['id']}/approve")
    await hub.run()
    assert (await hub.order(order.id)).status is OrderStatus.PRIPRAVENA


async def test_rejecting_integration_exception_cancels_order_and_siblings(hub):
    hub.ports.carrier_error = unavailable()
    product = await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "100.00")])
    for minutes in (0, 1, 3, 10):
        await hub.run(timedelta(minutes=minutes, seconds=1))
    worker, manager = await hub.sign_in(Role.SKLADNIK), await hub.sign_in(Role.ORDER_MANAGER)
    integration = await hub.exception(order)
    (item,) = await hub.items(order)
    await worker.post(f"/api/warehouse/picking/{order.id}/missing", {"itemId": str(item.id)}, expect=204)
    await manager.post(f"/api/exceptions/{integration.id}/claim", {"version": 1})
    await manager.post(f"/api/exceptions/{integration.id}/reject", {"reason": "Nelze doručit"})
    assert (await hub.order(order.id)).status is OrderStatus.ZRUSENA
    assert await hub.stock(product) == (5, 0)
    statuses = await hub.all(select(OrderException.status))
    assert statuses == [ExceptionStatus.ZAMITNUTA] * 2


async def test_ac_20_1_sla_breach(hub):
    """Opened on a working day at 09:00, still open at 13:01."""
    order = await hub.create_order([((await hub.add_product("A", 5)).sku, 1, "100.00")])
    opened = datetime(2026, 12, 9, 9, 0, tzinfo=PRAGUE)
    admin = await hub.sign_in(Role.ADMIN)
    async with hub.sessions.begin() as session:
        item = await open_exception(session, order.id, ExceptionType.RIZIKO, opened, SYSTEM)
    assert item.sla_due_at == datetime(2026, 12, 9, 13, 0, tzinfo=PRAGUE)
    await hub.worker.run_due_jobs(opened + timedelta(hours=3, minutes=59))
    assert hub.ports.messages == []
    for minute in (1, 30):
        await hub.worker.run_due_jobs(opened + timedelta(hours=4, minutes=minute))
    (alert,) = hub.ports.messages
    assert alert.recipient == admin.user.email
    assert order.order_number in alert.subject
    async with hub.sessions.begin() as session:
        await session.execute(update(OrderException).values(sla_due_at=utcnow() - timedelta(minutes=1)))
    (row,) = (await admin.get("/api/exceptions"))["items"]
    assert row["slaBreached"] is True


async def test_resolved_exception_sends_no_sla_alert(hub):
    order = await risky_order(hub)
    await hub.sign_in(Role.ADMIN)
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await claim(hub, manager, order)
    await manager.post(f"/api/exceptions/{detail['id']}/approve")
    await hub.run(timedelta(days=10))
    assert not any("lhůta" in subject for subject in hub.ports.subjects())


# --- Orders, audit, administration, KPI ----------------------------------------------------


async def test_ac_34_1_audit_view(hub):
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "100.00")])
    worker = await hub.sign_in(Role.SKLADNIK, "Standa")
    await hub.pick(worker, order)
    admin = await hub.sign_in(Role.ADMIN)
    page = await admin.get("/api/admin/audit", search=order.order_number)
    states = [
        (row["newValue"]["status"], row["actorName"] or row["actorType"])
        for row in page["items"]
        if row["action"] in ("CREATED", "STATUS_CHANGE")
    ]
    assert states == [
        ("NOVA", "SYSTEM"),
        ("REZERVOVANA", "SYSTEM"),
        ("HODNOCENA", "SYSTEM"),
        ("SCHVALENA_K_PRIPRAVE", "SYSTEM"),
        ("V_PRIPRAVE", "SYSTEM"),
        ("VYCHYSTANO", "Standa"),
    ]
    times = [row["occurredAt"] for row in page["items"]]
    assert times == sorted(times)


async def test_nfr_10_no_audit_mutation_endpoints(hub):
    methods = {m for path, ms in hub.app.openapi()["paths"].items() if "audit" in path for m in ms}
    assert methods == {"get"}
    assert not any("delete" in ms for ms in hub.app.openapi()["paths"].values())


async def test_audit_contains_no_customer_data(hub):
    order = await risky_order(hub)
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    detail = await claim(hub, manager, order)
    body = {"channel": "PHONE", "outcome": "Novák nebere", "note": "+420777123456"}
    await manager.post(f"/api/exceptions/{detail['id']}/contacts", body)
    await manager.post(f"/api/exceptions/{detail['id']}/reject", {"reason": "Novák nereaguje"})
    for log in await hub.all(select(AuditLog)):
        text = f"{log.old_value}{log.new_value}"
        assert not any(part in text for part in ("Novák", "tempmail", "777123456", "Václavské"))


async def test_ac_35_1_order_filters(hub):
    risky = await risky_order(hub)
    plain = await hub.create_order([("A", 1, "100.00")])
    manager = await hub.sign_in(Role.ORDER_MANAGER)

    async def numbers(**params):
        return [row["orderNumber"] for row in (await manager.get("/api/orders", **params))["items"]]

    assert await numbers(status="VYJIMKA") == [risky.order_number]
    assert await numbers() == [plain.order_number, risky.order_number]
    assert await numbers(search=plain.order_number[-3:]) == [plain.order_number]
    assert await numbers(search="%") == []
    assert await numbers(paymentMethod="DOBIRKA") == []
    today = utcnow().astimezone(PRAGUE).date()
    assert len(await numbers(dateFrom=today, dateTo=today)) == 2
    assert await numbers(dateTo=today - timedelta(days=1)) == []
    await manager.get("/api/orders", expect=422, dateFrom=today, dateTo=today - timedelta(days=1))
    assert len(await numbers(pageSize=1, page=2)) == 1
    for day in ("0001-01-01", "9999-12-31"):
        await manager.get("/api/orders", expect=422, dateFrom=day)
        await manager.get("/api/orders", expect=422, dateTo=day)


async def test_ac_10_1_and_nfr_12_threshold_change(hub):
    """Points are arranged so that both orders score 65."""
    admin = await hub.sign_in(Role.ADMIN)
    config = await admin.get("/api/admin/config")
    for rule in config["rules"]:
        body = {"points": 65, "isActive": rule["code"] == "R1", "parameter": rule["parameter"]}
        config = await admin.put(f"/api/admin/config/rules/{rule['code']}", body)
    await hub.add_product("A", 5)
    before = await hub.create_order([("A", 1, "100.00")])
    await hub.pay(before, "100.00")
    assert (await hub.order(before.id)).routing_path is RoutingPath.STP

    settings = config["settings"] | {"thresholdException": 60, "tm01Minutes": 5}
    settings["rulesVersion"] = config["rulesVersion"]
    changed = await admin.put("/api/admin/config/settings", settings)
    assert changed["rulesVersion"] == config["rulesVersion"] + 1
    after = await hub.create_order([("A", 1, "100.00")])
    (timer,) = [job for job in await hub.jobs(JobType.TM01_PAYMENT_TIMEOUT) if job.order_id == after.id]
    assert timer.run_at - after.created_at == timedelta(minutes=5)
    await hub.pay(after, "100.00")
    assert (await hub.order(after.id)).routing_path is RoutingPath.VYJIMKA

    old = await hub.one(select(RiskAssessment).where(RiskAssessment.order_id == before.id))
    assert (old.score, old.routing_path) == (65, RoutingPath.STP)
    log = await hub.one(select(AuditLog).where(AuditLog.entity_id == "threshold_exception"))
    assert (log.old_value, log.new_value) == ({"value": 70}, {"value": 60})
    assert log.actor_user_id == admin.user.id


async def test_invalid_configuration_is_rejected(hub):
    admin = await hub.sign_in(Role.ADMIN)
    settings = (await admin.get("/api/admin/config"))["settings"] | {"rulesVersion": 1}
    for change in (
        {"thresholdSms": 80},
        {"tm01Minutes": 0},
        {"workingHours": {"days": [], "start": "08:00", "end": "17:00"}},
        {"workingHours": {"days": [0], "start": "17:00", "end": "08:00"}},
    ):
        await admin.put("/api/admin/config/settings", settings | change, expect=422)
    for code, parameter in (
        ("R2a", {"min": "x", "max": "1"}),
        ("R2a", {"min": "5", "max": "1"}),
        ("R2b", {"above": "NaN"}),
        ("R6", {"domains": "a.cz"}),
        ("R6", None),
        ("R1", {"x": 1}),
    ):
        body = {"points": 1, "isActive": True, "parameter": parameter}
        await admin.put(f"/api/admin/config/rules/{code}", body, expect=422)
    assert (await admin.get("/api/admin/config"))["rulesVersion"] == 1


async def test_outdated_settings_do_not_undo_a_newer_change(hub):
    first, second = await hub.sign_in(Role.ADMIN), await hub.sign_in(Role.ADMIN)
    form = (await first.get("/api/admin/config"))["settings"] | {"rulesVersion": 1}
    blacklist = {"emails": ["zly@example.cz"], "phones": []}
    await first.put("/api/admin/config/settings", form | {"blacklist": blacklist})
    await second.put("/api/admin/config/settings", form | {"tm01Minutes": 5}, expect=409)
    settings = (await second.get("/api/admin/config"))["settings"]
    assert (settings["blacklist"], settings["tm01Minutes"]) == (blacklist, 30)


async def test_blacklist_applies_and_is_masked_in_audit(hub):
    admin = await hub.sign_in(Role.ADMIN)
    settings = (await admin.get("/api/admin/config"))["settings"] | {"rulesVersion": 1}
    settings["blacklist"] = {"emails": ["Zly@Example.cz"], "phones": ["+420 777 000 111"]}
    await admin.put("/api/admin/config/settings", settings)
    await hub.add_product("A", 5)
    for customer in ({"email": "zly@example.cz"}, {"phone": "+420777000111"}):
        order = await hub.create_order([("A", 1, "10.00")], paymentMethod="DOBIRKA", customer=customer)
        assert order.status is OrderStatus.VYJIMKA
    log = await hub.one(select(AuditLog).where(AuditLog.entity_id == "blacklist"))
    assert log.new_value == {"value": {"emails": ["z***@example.cz"], "phones": ["***111"]}}


async def test_ac_36_1_kpi(hub):
    await hub.add_product("A", 500)
    paths = [RoutingPath.STP] * 90 + [RoutingPath.SMS] * 7 + [RoutingPath.VYJIMKA] * 3
    for path in paths:
        order = await hub.create_order([("A", 1, "10.00")])
        async with hub.sessions.begin() as session:
            (await session.merge(order)).routing_path = path
    worker, manager = await hub.sign_in(Role.SKLADNIK), await hub.sign_in(Role.ORDER_MANAGER)
    handed = await hub.handed_over(worker, [("A", 1, "10.00")])
    async with hub.sessions.begin() as session:
        merged = await session.merge(handed)
        merged.routing_path = None
        shipment = await session.merge(await hub.shipment(handed))
        shipment.handed_over_at = merged.created_at + timedelta(minutes=87)
    today = utcnow().astimezone(PRAGUE).date().isoformat()
    result = await manager.get("/api/kpi", dateFrom=today, dateTo=today)
    assert (result["stpPercent"], result["smsPercent"], result["exceptionPercent"]) == (90, 7, 3)
    assert result["totalRouted"] == 100
    assert result["averageLeadTimeMinutes"] == 87
    assert result["daily"] == [{"date": today, "stp": 90, "sms": 7, "exception": 3}]


async def test_nfr_13_integration_failure_alerts_admin(hub):
    admin = await hub.sign_in(Role.ADMIN)
    hub.ports.carrier_error = unavailable()
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "100.00")])
    for minutes in (0, 1, 3, 10):
        await hub.run(timedelta(minutes=minutes, seconds=1))
    alerts = [m for m in hub.ports.messages if m.recipient == admin.user.email]
    assert len(alerts) == 1
    assert order.order_number in alerts[0].subject and "BOOK_CARRIER" in alerts[0].body


async def test_nfr_13_overdue_timer_alerts_without_a_worker(hub):
    admin = await hub.sign_in(Role.ADMIN)
    await hub.add_product("A", 5)
    order = await hub.create_order([("A", 1, "100.00")])
    monitoring = hub.app.state.context.services.monitoring
    due = order.created_at + timedelta(minutes=30)
    assert await monitoring.check_overdue_timers(hub.sessions, due + timedelta(minutes=1)) == 0
    moment = due + timedelta(minutes=4)
    counts = [await monitoring.check_overdue_timers(hub.sessions, moment) for _ in range(2)]
    assert counts == [1, 0]
    (alert,) = hub.ports.messages
    assert alert.recipient == admin.user.email
    jobs = await hub.jobs(JobType.TM01_PAYMENT_TIMEOUT)
    assert [job.status for job in jobs] == [JobStatus.PENDING]


async def test_nfr_13_every_overdue_timer_is_alerted(hub):
    await hub.sign_in(Role.ADMIN)
    await hub.add_product("A", 30)
    for _ in range(21):
        order = await hub.create_order([("A", 1, "100.00")])
    monitoring = hub.app.state.context.services.monitoring
    moment = order.created_at + timedelta(minutes=34)
    counts = [await monitoring.check_overdue_timers(hub.sessions, moment) for _ in range(3)]
    assert counts == [20, 1, 0]
