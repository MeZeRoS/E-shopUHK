"""Local adapters: they write to VAR_DIR and never contact a real service."""

import asyncio
import io
import json
import secrets
from collections.abc import Mapping
from decimal import Decimal
from pathlib import Path
from typing import Any

from app.clock import utcnow
from app.domain.enums import CarrierCode
from app.ports.interfaces import Booking, BookingRequest, Message, Ports
from app.presenters.documents import render_label

TRACKING_PREFIX = {CarrierCode.PPL: "PPL", CarrierCode.ZASILKOVNA: "Z", CarrierCode.DPD: "DPD"}


async def _write(path: Path, data: bytes) -> None:
    def write() -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    await asyncio.to_thread(write)


def _stamp() -> str:
    return f"{utcnow():%Y%m%d-%H%M%S-%f}"


class LocalPaymentGateway:
    def __init__(self, root: Path) -> None:
        self._root = root / "refunds"

    async def refund(self, external_id: str, amount: Decimal, *, idempotency_key: str) -> None:
        document = {"externalId": external_id, "amount": str(amount)}
        await _write(self._root / f"{idempotency_key}.json", json.dumps(document).encode())


class LocalNotifications:
    def __init__(self, root: Path) -> None:
        self._root = root / "messages"

    async def send(self, message: Message) -> None:
        name = f"{_stamp()}-{message.channel.value.lower()}"
        text = io.StringIO()
        text.write(f"To: {message.recipient}\nSubject: {message.subject}\n\n{message.body}\n")
        await _write(self._root / f"{name}.txt", text.getvalue().encode("utf-8"))
        for filename, data in message.attachments.items():
            await _write(self._root / f"{name}-{filename}", data)


class LocalCarrier:
    async def book_shipment(self, request: BookingRequest) -> Booking:
        tracking = f"{TRACKING_PREFIX[request.carrier]}{secrets.randbelow(10**10):010d}"
        label = await asyncio.to_thread(render_label, tracking, request)
        return Booking(tracking_number=tracking, label_data=label, label_format="PDF")


class LocalPrinter:
    def __init__(self, root: Path) -> None:
        self._root = root / "labels"

    async def print_label(self, tracking_number: str, data: bytes, label_format: str) -> None:
        await _write(self._root / f"{_stamp()}-{tracking_number}.{label_format.lower()}", data)


class LocalAccounting:
    def __init__(self, root: Path) -> None:
        self._root = root / "accounting"

    async def export_invoice(self, document: Mapping[str, Any], isdoc_xml: str) -> None:
        number = document["invoiceNumber"]
        await _write(self._root / f"{number}.json", json.dumps(document, ensure_ascii=False).encode("utf-8"))
        await _write(self._root / f"{number}.isdoc", isdoc_xml.encode("utf-8"))


def create_local_ports(var_dir: Path) -> Ports:
    return Ports(
        payments=LocalPaymentGateway(var_dir),
        notifications=LocalNotifications(var_dir),
        carrier=LocalCarrier(),
        printer=LocalPrinter(var_dir),
        accounting=LocalAccounting(var_dir),
    )
