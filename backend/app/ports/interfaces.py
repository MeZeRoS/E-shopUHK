"""Outbound ports for IF-02, IF-03, IF-05, IF-07 and IF-08."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Protocol

from app.domain.enums import CarrierCode, NotificationChannel


class IntegrationError(Exception):
    """`permanent` errors (HTTP 4xx) are not retried."""

    def __init__(self, message: str, *, permanent: bool = False) -> None:
        super().__init__(message)
        self.permanent = permanent


@dataclass(frozen=True)
class BookingRequest:
    carrier: CarrierCode
    reference: str
    recipient_name: str
    phone: str
    address: Mapping[str, Any]
    weight_g: int
    cod_amount: Decimal | None


@dataclass(frozen=True)
class Booking:
    tracking_number: str
    label_data: bytes
    label_format: str


@dataclass(frozen=True)
class Message:
    channel: NotificationChannel
    recipient: str
    subject: str
    body: str
    attachments: Mapping[str, bytes] = field(default_factory=dict)


class PaymentGatewayPort(Protocol):
    async def refund(self, external_id: str, amount: Decimal, *, idempotency_key: str) -> None: ...


class NotificationPort(Protocol):
    async def send(self, message: Message) -> None: ...


class CarrierPort(Protocol):
    async def book_shipment(self, request: BookingRequest) -> Booking: ...


class PrinterPort(Protocol):
    async def print_label(self, tracking_number: str, data: bytes, label_format: str) -> None: ...


class AccountingPort(Protocol):
    async def export_invoice(self, document: Mapping[str, Any], isdoc_xml: str) -> None: ...


@dataclass(frozen=True)
class Ports:
    payments: PaymentGatewayPort
    notifications: NotificationPort
    carrier: CarrierPort
    printer: PrinterPort
    accounting: AccountingPort
