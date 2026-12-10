"""Machine and public interfaces: IF-01, IF-02, IF-04, IF-06."""

from typing import Annotated

from fastapi import APIRouter, Header, Request, Response
from pydantic import ValidationError

from app.api.dependencies import Context, client_ip
from app.api.errors import RequestInvalidError
from app.api.security import verify_api_key, verify_signature
from app.clock import utcnow
from app.domain.exceptions import AuthenticationError
from app.presenters.schemas import (
    ApiModel,
    CarrierWebhook,
    CodSummaryOut,
    OrderAccepted,
    OrderIn,
    PaymentWebhook,
    WebhookResult,
)
from app.services.order_intake import NewOrder, NewOrderItem

router = APIRouter(prefix="/api")

SignatureHeader = Annotated[str | None, Header(alias="X-Signature")]
TimestampHeader = Annotated[str | None, Header(alias="X-Timestamp")]


def parse_body[T: ApiModel](model: type[T], body: bytes) -> T:
    """Validate only after the raw body was authenticated."""
    try:
        return model.model_validate_json(body)
    except ValidationError as error:
        raise RequestInvalidError(error.errors()) from error


def to_new_order(data: OrderIn) -> NewOrder:
    return NewOrder(
        eshop_order_id=data.eshop_order_id,
        payment_method=data.payment_method,
        carrier_code=data.carrier_code,
        is_limited_drop=data.is_limited_drop,
        email=data.customer.email,
        phone=data.customer.phone,
        first_name=data.customer.first_name,
        last_name=data.customer.last_name,
        shipping_address=data.shipping_address.model_dump(),
        billing_address=data.billing_address.model_dump(),
        items=tuple(NewOrderItem(item.sku, item.quantity, item.unit_price) for item in data.items),
    )


@router.post("/orders", status_code=201)
async def create_order(
    request: Request,
    response: Response,
    context: Context,
    api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
) -> OrderAccepted:
    if api_key is None:
        raise AuthenticationError("Missing API key")
    verify_api_key(api_key, context.settings.eshop_api_key)
    data = parse_body(OrderIn, await request.body())
    async with context.sessions.begin() as session:
        order, created = await context.services.intake.create(session, to_new_order(data), utcnow())
        result = OrderAccepted(order_id=order.id, order_number=order.order_number, status=order.status)
    if not created:
        response.status_code = 200
    return result


@router.post("/webhooks/payment")
async def payment_webhook(
    request: Request, context: Context, signature: SignatureHeader = None, timestamp: TimestampHeader = None
) -> WebhookResult:
    body = await request.body()
    verify_signature(body, signature, timestamp, context.settings.payment_webhook_secret)
    data = parse_body(PaymentWebhook, body)
    async with context.sessions.begin() as session:
        processed = await context.services.payments.receive(
            session, data.external_id, data.order_id, data.amount, utcnow()
        )
    return WebhookResult(processed=processed)


@router.post("/webhooks/carrier")
async def carrier_webhook(
    request: Request, context: Context, signature: SignatureHeader = None, timestamp: TimestampHeader = None
) -> WebhookResult:
    body = await request.body()
    verify_signature(body, signature, timestamp, context.settings.carrier_webhook_secret)
    data = parse_body(CarrierWebhook, body)
    service = context.services.carrier_events
    async with context.sessions.begin() as session:
        if data.event == "DELIVERED":
            processed = await service.delivered(
                session,
                data.external_event_id,
                data.tracking_number,
                data.occurred_at,
                data.collected_cod_amount,
                utcnow(),
            )
        else:
            processed = await service.returned(session, data.external_event_id, data.tracking_number)
    return WebhookResult(processed=processed)


@router.get("/cod/confirm/{token}")
async def preview_cod(token: str, request: Request, context: Context) -> CodSummaryOut:
    context.cod_limiter.check(client_ip(request))
    async with context.sessions() as session:
        return CodSummaryOut.model_validate(await context.services.cod.preview(session, token, utcnow()))


@router.post("/cod/confirm/{token}")
async def confirm_cod(token: str, request: Request, context: Context) -> CodSummaryOut:
    context.cod_limiter.check(client_ip(request))
    async with context.sessions.begin() as session:
        return CodSummaryOut.model_validate(await context.services.cod.confirm(session, token, utcnow()))
