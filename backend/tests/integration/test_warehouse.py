"""Phase 5: preparation, warehouse terminal, carrier events, invoicing; plus the GDPR job."""

import asyncio
from datetime import timedelta
from xml.etree import ElementTree as ET

import pytest
from sqlalchemy import select, update

from app.clock import utcnow
from app.db.models import AuditLog, Customer, Invoice, Notification, Order, Payment, Reservation
from app.domain.enums import (
    ExceptionType,
    JobStatus,
    JobType,
    OrderStatus,
    PaymentStatus,
    ReservationStatus,
    Role,
    ShipmentStatus,
    TemplateCode,
)
from app.services.maintenance import anonymize_inactive_customers, refresh_unclaimed_counts
from tests.support import ADDRESS, unavailable


@pytest.fixture
async def worker(hub):
    return await hub.sign_in(Role.SKLADNIK, "Standa Skladník")


def tracking_mails(hub):
    return [subject for subject in hub.ports.subjects() if "připravena k odeslání" in subject]


async def test_ac_21_1_split(hub, worker):
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "100.00")])
    (job,) = await hub.jobs(JobType.BOOK_CARRIER)
    assert job.run_at - order.created_at < timedelta(seconds=5)
    assert (await worker.get("/api/warehouse/picking/next"))["orderId"] == str(order.id)


async def test_ac_22_1_booking(hub):
    await hub.add_product("A", 5, weight_g=300)
    await hub.add_product("B", 5, weight_g=100)
    order = await hub.prepared_order([("A", 2, "100.00"), ("B", 1, "50.00")])
    await hub.run()
    shipment = await hub.shipment(order)
    assert shipment.tracking_number and shipment.label_data == b"%PDF-label"
    assert shipment.status is ShipmentStatus.OBJEDNANA
    (request,) = hub.ports.bookings
    assert (request.weight_g, str(request.cod_amount)) == (700, "250.00")


async def test_ac_23_1_items_sorted_by_location(hub, worker):
    await hub.add_product("X", 5, location="C-02")
    await hub.add_product("Y", 5, location="A-01")
    await hub.prepared_order([("X", 1, "10.00"), ("Y", 3, "10.00")])
    items = (await worker.get("/api/warehouse/picking/next"))["items"]
    assert [(i["location"], i["quantity"]) for i in items] == [("A-01", 3), ("C-02", 1)]


async def test_picking_queue_is_oldest_first_and_can_skip(hub, worker):
    await worker.get("/api/warehouse/picking/next", expect=204)
    await hub.add_product("A", 5)
    first, second = [str((await hub.prepared_order([("A", 1, "10.00")])).id) for _ in range(2)]

    async def following(**params):
        return (await worker.get("/api/warehouse/picking/next", **params))["orderId"]

    assert await following() == first
    assert await following(after=first) == second
    assert await following(after=second) == first


async def test_ac_24_scan_errors(hub, worker):
    wanted, other = await hub.add_product("A", 5), await hub.add_product("B", 5)
    order = await hub.prepared_order([("A", 2, "10.00")])
    scan = f"/api/warehouse/picking/{order.id}/scan"
    assert (await worker.post(scan, {"ean": other.ean}, expect=409))["code"] == "wrong_ean"
    assert (await hub.items(order))[0].scanned_quantity == 0
    await worker.post(f"/api/warehouse/picking/{order.id}/complete", expect=409)
    for _ in range(2):
        state = await worker.post(scan, {"ean": wanted.ean})
    assert state["items"][0]["scannedQuantity"] == 2
    assert (await worker.post(scan, {"ean": wanted.ean}, expect=409))["code"] == "quantity_exceeded"
    assert (await hub.items(order))[0].scanned_quantity == 2
    await worker.post(f"/api/warehouse/picking/{order.id}/complete", expect=204)
    assert (await hub.order(order.id)).status is OrderStatus.VYCHYSTANO


async def test_ac_25_1_weight_deviation(hub, worker):
    await hub.add_product("A", 5, weight_g=500)
    order = await hub.prepared_order([("A", 2, "10.00")])
    await hub.pick(worker, order)
    path = f"/api/warehouse/packing/{order.id}"
    body = {"packagingType": "BOX_S", "weightG": 1300, "confirmDeviation": False}
    assert (await worker.post(path, body, expect=409))["code"] == "weight_deviation"
    assert (await hub.shipment(order)).weight_g is None
    assert (await worker.get(f"/api/warehouse/packing/{order.order_number}"))["expectedWeightG"] == 1000
    await worker.post(path, body | {"confirmDeviation": True})
    assert (await hub.shipment(order)).weight_g == 1300


async def test_exactly_twenty_percent_needs_no_confirmation(hub, worker):
    await hub.add_product("A", 5, weight_g=500)
    order = await hub.prepared_order([("A", 2, "10.00")])
    await hub.pick(worker, order)
    body = {"packagingType": "BOX_S", "weightG": 1200, "confirmDeviation": False}
    await worker.post(f"/api/warehouse/packing/{order.id}", body)


async def test_ac_26_1_packed_before_label(hub, worker):
    hub.ports.carrier_error = unavailable()
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "10.00")])
    await hub.run()
    await hub.pick(worker, order)
    await hub.pack(worker, order)
    path = f"/api/warehouse/packing/{order.order_number}"
    assert (await worker.get(path))["labelState"] == "WAITING_FOR_LABEL"
    assert await hub.jobs(JobType.PRINT_LABEL) == []
    hub.ports.carrier_error = None
    now = await hub.run(timedelta(seconds=12))
    (job,) = await hub.jobs(JobType.PRINT_LABEL)
    assert job.run_at == now
    assert len(hub.ports.prints) == 1
    assert (await worker.get(path))["labelState"] == "PRINTED"


async def test_ac_26_2_label_before_packing(hub, worker):
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "10.00")])
    await hub.run()
    await hub.pick(worker, order)
    await hub.run(timedelta(days=2))
    assert hub.ports.prints == []
    assert await hub.jobs(JobType.PRINT_LABEL) == []


async def test_ac_27_1_join_prints_and_mails_once(hub, worker):
    await hub.add_product("A", 5)
    order = await hub.ready_order(worker, [("A", 1, "10.00")])
    assert len(hub.ports.prints) == 1
    assert len(tracking_mails(hub)) == 1
    for _ in range(2):
        await worker.post(f"/api/warehouse/packing/{order.id}/reprint")
    await hub.run()
    assert len(hub.ports.prints) == 3
    assert len(tracking_mails(hub)) == 1


async def test_failed_print_can_be_repeated(hub, worker):
    hub.ports.printer_error = unavailable()
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "10.00")])
    await hub.pick(worker, order)
    await hub.pack(worker, order)
    for minutes in (0, 1, 3, 10):
        await hub.run(timedelta(minutes=minutes, seconds=1))
    path = f"/api/warehouse/packing/{order.order_number}"
    assert (await worker.get(path))["labelState"] == "PRINT_FAILED"
    hub.ports.printer_error = None
    await worker.post(f"/api/warehouse/packing/{order.id}/reprint")
    await hub.run()
    assert (await worker.get(path))["labelState"] == "PRINTED"
    assert len(tracking_mails(hub)) == 1


async def test_ac_28_1_handover(hub, worker):
    await hub.add_product("A", 50)
    orders = [await hub.ready_order(worker, [("A", 1, "10.00")]) for _ in range(5)]
    parcels = await worker.get("/api/warehouse/handover/PPL")
    numbers = [parcel["trackingNumber"] for parcel in parcels]
    assert len(numbers) == 5
    for number in numbers:
        await worker.post("/api/warehouse/handover/PPL/scan", {"trackingNumber": number})
    result = await worker.post("/api/warehouse/handover/PPL/confirm", {"trackingNumbers": numbers})
    assert result["count"] == 5
    for order in orders:
        assert (await hub.order(order.id)).status is OrderStatus.PREDANA_DOPRAVCI
    pdf = await worker.client.get(f"/api/warehouse/handover/protocols/{result['protocolId']}.pdf")
    assert pdf.content.startswith(b"%PDF")
    text = pdf_text(pdf.content)
    assert all(number in text for number in numbers)
    await worker.post("/api/warehouse/handover/PPL/confirm", {"trackingNumbers": numbers}, expect=409)


async def test_ac_28_2_wrong_carrier(hub, worker):
    await hub.add_product("A", 5)
    mine = await hub.ready_order(worker, [("A", 1, "10.00")])
    other = await hub.ready_order(worker, [("A", 1, "10.00")], carrierCode="DPD")
    numbers = [(await hub.shipment(order)).tracking_number for order in (mine, other)]
    problem = await worker.post(
        "/api/warehouse/handover/PPL/scan", {"trackingNumber": numbers[1]}, expect=409
    )
    assert problem["code"] == "wrong_carrier"
    await worker.post("/api/warehouse/handover/PPL/confirm", {"trackingNumbers": numbers}, expect=409)
    for order in (mine, other):
        assert (await hub.order(order.id)).status is OrderStatus.PRIPRAVENA


def pdf_text(data: bytes) -> str:
    import io

    from pypdf import PdfReader

    return "\n".join(page.extract_text() for page in PdfReader(io.BytesIO(data)).pages)


async def test_ac_29_1_and_30_1_delivery(hub, worker):
    product = await hub.add_product("A", 10, name="Žluťoučký kůň")
    order = await hub.handed_over(worker, [("A", 2, "617.25")])
    assert await hub.stock(product) == (10, 2)
    assert (await hub.carrier_event(order, "DELIVERED", collected="1234.50")).json() == {"processed": True}
    assert await hub.stock(product) == (8, 0)
    assert (await hub.one(select(Reservation))).status is ReservationStatus.SPLNENA
    shipment = await hub.shipment(order)
    assert shipment.status is ShipmentStatus.DORUCENA and shipment.delivered_at
    assert (await hub.order(order.id)).status is OrderStatus.DORUCENA
    payment = await hub.one(select(Payment))
    assert (payment.status, str(payment.amount)) == (PaymentStatus.PRIJATA, "1234.50")
    assert (await hub.one(select(Customer))).completed_orders_count == 4

    await hub.run()
    invoice = await hub.one(select(Invoice))
    assert invoice.invoice_number == f"FV{utcnow().year}00001"
    mail = hub.ports.messages[-1]
    assert mail.attachments == {f"{invoice.invoice_number}.pdf": invoice.pdf_bytes}
    assert invoice.exported_to_accounting
    assert hub.ports.exports[0]["netAmount"] == "1020.25"

    # NFR-11: Czech text and currency format survive in the PDF.
    text = pdf_text(invoice.pdf_bytes).replace(" ", " ")
    assert "Žluťoučký kůň A"[:13] in text
    assert "1 234,50 Kč" in text
    root = ET.fromstring(invoice.isdoc_xml)
    space = {"i": "http://isdoc.cz/namespace/2013"}
    assert root.findtext("i:ID", namespaces=space) == invoice.invoice_number
    assert root.findtext("i:LegalMonetaryTotal/i:PayableAmount", namespaces=space) == "1234.50"

    manager = await hub.sign_in(Role.ORDER_MANAGER)
    response = await manager.client.get(f"/api/orders/{order.id}/invoice.pdf")
    assert response.content == invoice.pdf_bytes


async def test_ac_29_2_invalid_signature(hub, worker):
    product = await hub.add_product("A", 5)
    order = await hub.handed_over(worker, [("A", 1, "10.00")])
    for options in ({"signature": "sha256=" + "0" * 64}, {"age": 301}):
        assert (await hub.carrier_event(order, "DELIVERED", **options)).status_code == 401
    assert (await hub.order(order.id)).status is OrderStatus.PREDANA_DOPRAVCI
    assert await hub.stock(product) == (5, 1)
    # A signature made with the payment secret is not valid here.
    payload = {
        "externalEventId": "E",
        "trackingNumber": "T",
        "event": "DELIVERED",
        "occurredAt": utcnow().isoformat(),
    }
    response = await hub.signed("/api/webhooks/carrier", payload, hub.settings.payment_webhook_secret)
    assert response.status_code == 401


async def test_nfr_04_carrier_webhook_is_idempotent(hub, worker):
    product = await hub.add_product("A", 10)
    order = await hub.handed_over(worker, [("A", 2, "10.00")])
    responses = await asyncio.gather(*(hub.carrier_event(order, "DELIVERED", "E1") for _ in range(3)))
    assert [r.status_code for r in responses] == [200] * 3
    # The same delivery under a new event id changes nothing either.
    assert (await hub.carrier_event(order, "DELIVERED", "E2")).json() == {"processed": False}
    assert await hub.stock(product) == (8, 0)
    assert len(await hub.all(select(Invoice))) == 1


async def test_webhook_before_handover_can_be_redelivered(hub, worker):
    await hub.add_product("A", 5)
    order = await hub.ready_order(worker, [("A", 1, "10.00")])
    assert (await hub.carrier_event(order, "DELIVERED", "E1")).status_code == 409
    number = (await hub.shipment(order)).tracking_number
    await worker.post("/api/warehouse/handover/PPL/confirm", {"trackingNumbers": [number]})
    assert (await hub.carrier_event(order, "DELIVERED", "E1")).json() == {"processed": True}


async def returned(hub, worker, quantity=2):
    product = await hub.add_product("A", 10)
    order = await hub.handed_over(worker, [("A", quantity, "10.00")])
    assert (await hub.carrier_event(order, "RETURNED")).json() == {"processed": True}
    return product, order


async def inspect(hub, worker, order, undamaged, damaged, expect=204):
    (item,) = await hub.items(order)
    body = {"items": [{"itemId": str(item.id), "undamaged": undamaged, "damaged": damaged}]}
    return await worker.post(f"/api/warehouse/returns/{order.id}/inspect", body, expect)


async def test_ac_31_1_returned(hub, worker):
    _, order = await returned(hub, worker)
    assert (await hub.order(order.id)).status is OrderStatus.VRACENA
    assert [row["orderId"] for row in await worker.get("/api/warehouse/returns")] == [str(order.id)]
    assert (await hub.carrier_event(order, "DELIVERED")).status_code == 409


async def test_ac_32_1_undamaged_return(hub, worker):
    product, order = await returned(hub, worker)
    assert await hub.stock(product) == (10, 2)
    await inspect(hub, worker, order, 1, 0, expect=422)
    await inspect(hub, worker, order, 2, 0)
    assert await hub.stock(product) == (10, 0)
    assert (await hub.one(select(Customer))).unclaimed_cod_12m_count == 1
    assert (await hub.order(order.id)).status is OrderStatus.NEDORUCENA
    await inspect(hub, worker, order, 2, 0, expect=409)


async def test_ac_32_2_damaged_return(hub, worker):
    product, order = await returned(hub, worker)
    await inspect(hub, worker, order, 1, 1)
    assert await hub.stock(product) == (9, 0)
    log = await hub.one(select(AuditLog).where(AuditLog.action == "DAMAGE_WRITE_OFF"))
    assert (log.entity_id, log.new_value["quantity"]) == (str(product.id), 1)
    assert log.actor_user_id == worker.user.id


async def test_uc_05_manual_intake_before_webhook(hub, worker):
    await hub.add_product("A", 5)
    order = await hub.handed_over(worker, [("A", 1, "10.00")])
    number = (await hub.shipment(order)).tracking_number
    found = await worker.post("/api/warehouse/returns/scan", {"code": number})
    assert found["needsManualIntake"] is True
    taken = await worker.post(f"/api/warehouse/returns/{order.id}/manual-intake")
    assert (taken["orderStatus"], taken["needsManualIntake"]) == ("VRACENA", False)
    log = await hub.one(select(AuditLog).where(AuditLog.action == "MANUAL_RETURN_INTAKE"))
    assert log.actor_user_id == worker.user.id
    await inspect(hub, worker, order, 1, 0)
    late = await hub.carrier_event(order, "RETURNED")
    assert (late.status_code, late.json()) == (200, {"processed": False})
    assert (await hub.order(order.id)).status is OrderStatus.NEDORUCENA


async def test_ac_37_1_missing_item(hub, worker):
    await hub.add_product("A", 5)
    order = await hub.prepared_order([("A", 1, "10.00")])
    (item,) = await hub.items(order)
    await worker.post(f"/api/warehouse/picking/{order.id}/missing", {"itemId": str(item.id)}, expect=204)
    await worker.get("/api/warehouse/picking/next", expect=204)
    manager = await hub.sign_in(Role.ORDER_MANAGER)
    (row,) = (await manager.get("/api/exceptions"))["items"]
    assert row["exceptionType"] == ExceptionType.CHYBI_ZBOZI
    await manager.post(f"/api/exceptions/{row['id']}/claim", {"version": row["version"]})
    await manager.post(f"/api/exceptions/{row['id']}/approve")
    assert (await worker.get("/api/warehouse/picking/next"))["orderId"] == str(order.id)


async def test_nfr_08_anonymization(hub, worker):
    await hub.add_product("A", 20)
    old = await hub.handed_over(worker, [("A", 1, "10.00")])
    await hub.carrier_event(old, "DELIVERED")
    await hub.run()
    open_order = await hub.prepared_order([("A", 1, "10.00")])
    recent = await hub.handed_over(worker, [("A", 1, "10.00")])
    await hub.carrier_event(recent, "DELIVERED")
    now = utcnow()
    async with hub.sessions.begin() as session:
        await session.execute(
            update(Customer)
            .where(Customer.id.in_([old.customer_id, open_order.customer_id]))
            .values(last_order_at=now - timedelta(days=37 * 31))
        )
    invoice = await hub.one(select(Invoice).where(Invoice.order_id == old.id))
    async with hub.sessions.begin() as session:
        assert await anonymize_inactive_customers(session, now) == 1
    customer = await hub.one(select(Customer).where(Customer.id == old.customer_id))
    assert customer.first_name == customer.last_name == "[anonymizováno]"
    assert customer.email.endswith("@anonymized.invalid")
    assert customer.phone == "" and customer.anonymized_at == now
    order = await hub.one(select(Order).where(Order.id == old.id))
    assert ADDRESS["street"] not in str(order.shipping_address) + str(order.billing_address)
    recipients = await hub.all(select(Notification.recipient).where(Notification.order_id == old.id))
    assert set(recipients) == {"[anonymizováno]"}
    kept = await hub.one(select(Invoice).where(Invoice.order_id == old.id))
    assert (kept.pdf_bytes, kept.isdoc_xml) == (invoice.pdf_bytes, invoice.isdoc_xml)
    untouched = await hub.all(select(Customer.first_name).where(Customer.anonymized_at.is_(None)))
    assert untouched == ["Jan", "Jan"]


async def test_old_cod_returns_stop_counting(hub, worker):
    _, order = await returned(hub, worker, 1)
    await inspect(hub, worker, order, 1, 0)
    for after, expected in ((timedelta(days=300), 1), (timedelta(days=400), 0)):
        async with hub.sessions.begin() as session:
            await refresh_unclaimed_counts(session, utcnow() + after)
        assert (await hub.one(select(Customer))).unclaimed_cod_12m_count == expected


async def test_notification_templates_render_in_czech(hub, worker):
    """Every customer template was sent at least once by the flows below."""
    await hub.add_product("A", 50)
    await hub.add_product("Z", 0)
    await hub.create_order([("Z", 1, "10.00")])
    await hub.create_order([("A", 1, "10.00")])
    await hub.create_order([("A", 1, "3200.00")], paymentMethod="DOBIRKA")
    await hub.run()
    delivered = await hub.handed_over(worker, [("A", 1, "10.00")])
    await hub.carrier_event(delivered, "DELIVERED")
    await hub.run(timedelta(hours=3))
    sent = set(await hub.all(select(Notification.template_code)))
    assert sent >= {
        TemplateCode.CANCEL_OUT_OF_STOCK,
        TemplateCode.CANCEL_UNPAID,
        TemplateCode.COD_VERIFICATION,
        TemplateCode.CANCEL_COD_EXPIRED,
        TemplateCode.SHIPMENT_TRACKING,
        TemplateCode.ORDER_DELIVERED_INVOICE,
    }
    assert all("bjedn" in message.body for message in hub.ports.messages)
    (job,) = await hub.jobs(JobType.EXPORT_INVOICE)
    assert job.status is JobStatus.DONE
