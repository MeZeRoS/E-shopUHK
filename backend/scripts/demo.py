"""Plays the e-shop, payment gateway and carrier against a locally running OrderHub.

uv run python -m scripts.demo order --scenario cod
uv run python -m scripts.demo pay 2026-000001
uv run python -m scripts.demo deliver 2026-000001
uv run python -m scripts.demo return 2026-000001
uv run python -m scripts.demo eans 2026-000001
uv run python -m scripts.demo messages
"""

import argparse
import asyncio
import io
import json
import secrets
import sys
import time
from decimal import Decimal
from typing import Any

import httpx
from sqlalchemy import select

from app.api.security import sign
from app.clock import utcnow
from app.config import Settings, get_settings
from app.db.models import Order, OrderItem, Product, Shipment
from app.db.session import create_engine, create_session_factory

PRAGUE = {"street": "Václavské náměstí 1", "city": "Praha", "postalCode": "11000", "country": "CZ"}
BRNO = {"street": "Masarykova 10", "city": "Brno", "postalCode": "60200", "country": "CZ"}

# items, payment method, email domain, billing address
SCENARIOS: dict[str, tuple[list[tuple[str, int, str]], str, str, dict[str, str]]] = {
    "online": (
        [("MERCH-HOODIE-BLK-L", 1, "1290.00"), ("MERCH-TEE-WHT-M", 2, "590.00")],
        "ONLINE",
        "example.cz",
        PRAGUE,
    ),
    "cod": (
        [("MERCH-TEE-BLK-M", 1, "590.00"), ("MERCH-MUG-LOGO", 2, "249.00")],
        "DOBIRKA",
        "example.cz",
        PRAGUE,
    ),
    "cod-confirm": ([("MERCH-HOODIE-GRY-XL", 2, "1600.00")], "DOBIRKA", "example.cz", PRAGUE),
    "risky": ([("MERCH-HOODIE-BLK-M", 4, "1290.00")], "DOBIRKA", "tempmail.com", BRNO),
    "out-of-stock": ([("MERCH-SOCKS-LOGO", 1, "149.00")], "ONLINE", "example.cz", PRAGUE),
}


async def find_order(
    settings: Settings, number: str
) -> tuple[Order, Shipment | None, list[tuple[Product, int]]]:
    engine = create_engine(settings.database_url)
    try:
        async with create_session_factory(engine)() as session:
            order = await session.scalar(select(Order).where(Order.order_number == number))
            if order is None:
                raise SystemExit(f"Order {number} does not exist.")
            shipment = await session.scalar(select(Shipment).where(Shipment.order_id == order.id))
            rows = await session.execute(
                select(Product, OrderItem.quantity)
                .join(OrderItem, OrderItem.product_id == Product.id)
                .where(OrderItem.order_id == order.id)
                .order_by(Product.location)
            )
            return order, shipment, [(product, quantity) for product, quantity in rows]
    finally:
        await engine.dispose()


def show(response: httpx.Response) -> dict[str, Any]:
    result: dict[str, Any] = response.json()
    if response.is_error:
        raise SystemExit(f"Refused ({response.status_code}): {result['detail']}")
    return result


def api_address(settings: Settings) -> str:
    """scripts/start.ps1 saves the port it chose, because 8000 may be taken."""
    file = settings.var_dir / "api-port.txt"
    port = file.read_text(encoding="utf-8").strip() if file.exists() else "8000"
    return f"http://127.0.0.1:{port}"


def send_order(api: str, settings: Settings, scenario: str, carrier: str) -> None:
    items, method, domain, billing = SCENARIOS[scenario]
    code = secrets.token_hex(4)
    payload = {
        "eshopOrderId": f"DEMO-{code}",
        "paymentMethod": method,
        "carrierCode": carrier,
        "customer": {
            "email": f"demo-{code}@{domain}",
            "phone": "+420777123456",
            "firstName": "Jan",
            "lastName": "Novák",
        },
        "shippingAddress": PRAGUE,
        "billingAddress": billing,
        "items": [{"sku": sku, "quantity": quantity, "unitPrice": price} for sku, quantity, price in items],
    }
    headers = {"X-API-Key": settings.eshop_api_key}
    result = show(httpx.post(f"{api}/api/orders", json=payload, headers=headers))
    print(f"Order {result['orderNumber']} created, status {result['status']}.")


def send_webhook(url: str, payload: dict[str, Any], secret: str) -> None:
    body = json.dumps(payload).encode()
    headers = {
        "X-Signature": sign(body, secret),
        "X-Timestamp": str(int(time.time())),
        "Content-Type": "application/json",
    }
    result = show(httpx.post(url, content=body, headers=headers))
    print("Processed." if result["processed"] else "Ignored, nothing to change.")


def pay(api: str, settings: Settings, number: str, amount: Decimal | None) -> None:
    order, _, _ = asyncio.run(find_order(settings, number))
    payload = {
        "externalId": f"DEMO-PAY-{secrets.token_hex(6)}",
        "orderId": str(order.id),
        "amount": str(amount if amount is not None else order.total_amount),
        "status": "PAID",
    }
    send_webhook(f"{api}/api/webhooks/payment", payload, settings.payment_webhook_secret)


def carrier_event(api: str, settings: Settings, number: str, event: str) -> None:
    _, shipment, _ = asyncio.run(find_order(settings, number))
    if shipment is None or shipment.tracking_number is None:
        raise SystemExit("The order has no tracking number yet. Is the worker running?")
    payload = {
        "externalEventId": f"DEMO-EVT-{secrets.token_hex(6)}",
        "trackingNumber": shipment.tracking_number,
        "event": event,
        "occurredAt": utcnow().isoformat(),
        "collectedCodAmount": str(shipment.cod_amount)
        if event == "DELIVERED" and shipment.cod_amount
        else None,
    }
    send_webhook(f"{api}/api/webhooks/carrier", payload, settings.carrier_webhook_secret)


def show_codes(settings: Settings, number: str) -> None:
    order, shipment, items = asyncio.run(find_order(settings, number))
    print(f"Order {order.order_number}, status {order.status}")
    for product, quantity in items:
        print(f"  {product.location}  EAN {product.ean}  {quantity}x  {product.name}")
    weight = sum(product.weight_g * quantity for product, quantity in items)
    print(f"  Expected weight: {weight} g")
    print(f"  Tracking number: {(shipment and shipment.tracking_number) or 'not assigned yet'}")


def show_messages(settings: Settings, count: int) -> None:
    files = sorted((settings.var_dir / "messages").glob("*.txt"))[-count:]
    if not files:
        print("No messages yet. Is the worker running?")
    for file in files:
        print(f"--- {file.name}\n{file.read_text(encoding='utf-8')}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Send demo events to a local OrderHub.")
    parser.add_argument("--api", help="API address; by default the one scripts/start.ps1 chose")
    commands = parser.add_subparsers(dest="command", required=True)
    order = commands.add_parser("order", help="send a new e-shop order")
    order.add_argument("--scenario", choices=list(SCENARIOS), default="online")
    order.add_argument("--carrier", choices=["PPL", "ZASILKOVNA", "DPD"], default="PPL")
    for name, text in (
        ("pay", "confirm an online payment"),
        ("deliver", "report the parcel as delivered"),
        ("return", "report the parcel as returned"),
        ("eans", "print the codes to scan for an order"),
    ):
        command = commands.add_parser(name, help=text)
        command.add_argument("number", help="order number, such as 2026-000001")
        if name == "pay":
            command.add_argument("--amount", type=Decimal, help="pay a different amount")
    messages = commands.add_parser("messages", help="print the latest emails and SMS")
    messages.add_argument("--count", type=int, default=5)
    args = parser.parse_args()
    if isinstance(sys.stdout, io.TextIOWrapper) and not sys.stdout.isatty():
        # Redirected output would otherwise use a code page without Czech letters.
        sys.stdout.reconfigure(encoding="utf-8")

    settings = get_settings()
    if settings.environment == "production":
        raise SystemExit("The demo script does not run in production.")
    api = args.api or api_address(settings)
    try:
        match args.command:
            case "order":
                send_order(api, settings, args.scenario, args.carrier)
            case "pay":
                pay(api, settings, args.number, args.amount)
            case "deliver":
                carrier_event(api, settings, args.number, "DELIVERED")
            case "return":
                carrier_event(api, settings, args.number, "RETURNED")
            case "eans":
                show_codes(settings, args.number)
            case "messages":
                show_messages(settings, args.count)
    except httpx.ConnectError as error:
        raise SystemExit(f"OrderHub is not running at {api}.") from error


if __name__ == "__main__":
    main()
