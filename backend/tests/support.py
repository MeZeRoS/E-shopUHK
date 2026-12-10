"""Test doubles and helpers shared by integration tests."""

import itertools
import json
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from fastapi import FastAPI
from httpx import AsyncClient, Response
from sqlalchemy import select

from app.api.security import sign
from app.clock import utcnow
from app.config import Settings
from app.db.models import Customer, Order, Product, ScheduledJob, StockItem
from app.db.session import SessionFactory
from app.domain.enums import JobType
from app.ports.interfaces import Booking, BookingRequest, IntegrationError, Message, Ports
from app.worker import Worker
from scripts.seed_dev_data import ean13

_counter = itertools.count(1)


def unavailable() -> IntegrationError:
    return IntegrationError("HTTP 503")


@dataclass
class FakePorts:
    """Deterministic adapters. Set `*_error` to make the next calls fail."""

    refunds: list[tuple[str, Decimal]] = field(default_factory=list)
    messages: list[Message] = field(default_factory=list)
    bookings: list[BookingRequest] = field(default_factory=list)
    booking_attempts: int = 0
    prints: list[str] = field(default_factory=list)
    exports: list[dict[str, Any]] = field(default_factory=list)
    refund_error: IntegrationError | None = None
    message_error: IntegrationError | None = None
    carrier_error: IntegrationError | None = None
    printer_error: IntegrationError | None = None
    accounting_error: IntegrationError | None = None

    def as_ports(self) -> Ports:
        return Ports(self, self, self, self, self)

    async def refund(self, external_id: str, amount: Decimal, *, idempotency_key: str) -> None:
        if self.refund_error:
            raise self.refund_error
        self.refunds.append((external_id, amount))

    async def send(self, message: Message) -> None:
        if self.message_error:
            raise self.message_error
        self.messages.append(message)

    async def book_shipment(self, request: BookingRequest) -> Booking:
        self.booking_attempts += 1
        if self.carrier_error:
            raise self.carrier_error
        self.bookings.append(request)
        return Booking(f"{request.carrier.value}{next(_counter):010d}", b"%PDF-label", "PDF")

    async def print_label(self, tracking_number: str, data: bytes, label_format: str) -> None:
        if self.printer_error:
            raise self.printer_error
        self.prints.append(tracking_number)

    async def export_invoice(self, document: Any, isdoc_xml: str) -> None:
        if self.accounting_error:
            raise self.accounting_error
        self.exports.append(dict(document))

    def subjects(self) -> list[str]:
        return [message.subject for message in self.messages]


ADDRESS = {"street": "Václavské náměstí 1", "city": "Praha", "postalCode": "11000", "country": "CZ"}


def order_payload(items: list[tuple[str, int, str]], **overrides: Any) -> dict[str, Any]:
    number = next(_counter)
    customer = {
        "email": f"zakaznik{number}@example.cz",
        "phone": "+420777123456",
        "firstName": "Jan",
        "lastName": "Novák",
    } | overrides.pop("customer", {})
    return {
        "eshopOrderId": f"ESHOP-{uuid.uuid4()}",
        "paymentMethod": "ONLINE",
        "carrierCode": "PPL",
        "isLimitedDrop": False,
        "customer": customer,
        "shippingAddress": ADDRESS,
        "billingAddress": ADDRESS,
        "items": [{"sku": s, "quantity": q, "unitPrice": p} for s, q, p in items],
    } | overrides


@dataclass
class Hub:
    app: FastAPI
    client: AsyncClient
    settings: Settings
    sessions: SessionFactory
    worker: Worker
    ports: FakePorts

    async def add_product(
        self, sku: str, on_hand: int, *, location: str = "A-01-01", weight_g: int = 500, name: str = ""
    ) -> Product:
        async with self.sessions.begin() as session:
            product = Product(
                sku=sku, ean=ean13(next(_counter)), name=name or sku, weight_g=weight_g, location=location
            )
            session.add(product)
            await session.flush()
            session.add(StockItem(product_id=product.id, on_hand=on_hand))
        return product

    async def add_customer(self, email: str, **values: Any) -> Customer:
        async with self.sessions.begin() as session:
            customer = Customer(
                email=email, phone="+420777123456", first_name="Jan", last_name="Novák", **values
            )
            session.add(customer)
        return customer

    async def post_order(self, payload: dict[str, Any], key: str | None = None) -> Response:
        headers = {"X-API-Key": key or self.settings.eshop_api_key}
        return await self.client.post("/api/orders", json=payload, headers=headers)

    async def create_order(self, items: list[tuple[str, int, str]], **overrides: Any) -> Order:
        response = await self.post_order(order_payload(items, **overrides))
        assert response.status_code == 201, response.text
        return await self.order(response.json()["orderId"])

    async def signed(
        self, path: str, payload: dict[str, Any], secret: str, *, age: int = 0, signature: str | None = None
    ) -> Response:
        body = json.dumps(payload).encode()
        headers = {
            "X-Signature": signature or sign(body, secret),
            "X-Timestamp": str(int(time.time()) - age),
            "Content-Type": "application/json",
        }
        return await self.client.post(path, content=body, headers=headers)

    async def pay(self, order: Order, amount: str, external_id: str | None = None, **kw: Any) -> Response:
        payload = {
            "externalId": external_id or f"PAY-{uuid.uuid4()}",
            "orderId": str(order.id),
            "amount": amount,
            "status": "PAID",
        }
        return await self.signed("/api/webhooks/payment", payload, self.settings.payment_webhook_secret, **kw)

    async def order(self, order_id: uuid.UUID | str) -> Order:
        return await self.one(select(Order).where(Order.id == uuid.UUID(str(order_id))))

    async def stock(self, product: Product) -> tuple[int, int]:
        row = await self.one(select(StockItem).where(StockItem.product_id == product.id))
        return row.on_hand, row.reserved

    async def one(self, statement: Any) -> Any:
        async with self.sessions() as session:
            return (await session.scalars(statement)).one()

    async def all(self, statement: Any) -> list[Any]:
        async with self.sessions() as session:
            return list(await session.scalars(statement))

    async def jobs(self, job_type: JobType) -> list[ScheduledJob]:
        return await self.all(select(ScheduledJob).where(ScheduledJob.job_type == job_type))

    async def run(self, after: timedelta = timedelta(seconds=1)) -> datetime:
        """Run all jobs due `after` from now and return that moment."""
        now = utcnow() + after
        await self.worker.run_due_jobs(now)
        return now

    def cod_token(self) -> str:
        for message in reversed(self.ports.messages):
            if match := re.search(r"/cod/confirm/([\w-]+)", message.body):
                return match.group(1)
        raise AssertionError("No COD link was sent")
