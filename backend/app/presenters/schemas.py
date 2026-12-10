"""Pydantic request and response models. JSON fields are camelCase."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    EmailStr,
    Field,
    model_validator,
)
from pydantic.alias_generators import to_camel

from app.domain.enums import CarrierCode, OrderStatus, PaymentMethod


class ApiModel(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        alias_generator=to_camel,
        populate_by_name=True,
        from_attributes=True,
    )


def _compact(value: object) -> object:
    return "".join(value.split()) if isinstance(value, str) else value


Money = Annotated[Decimal, Field(ge=0, max_digits=10, decimal_places=2)]
Phone = Annotated[str, BeforeValidator(_compact), Field(pattern=r"^\+[1-9][0-9]{7,14}$")]
PostalCode = Annotated[str, BeforeValidator(_compact), Field(pattern=r"^[0-9]{5}$")]
LowerEmail = Annotated[EmailStr, Field(max_length=254), AfterValidator(str.lower)]


class CustomerIn(ApiModel):
    email: LowerEmail
    phone: Phone
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(min_length=1, max_length=100)


class Address(ApiModel):
    street: str = Field(min_length=1, max_length=200)
    city: str = Field(min_length=1, max_length=100)
    postal_code: PostalCode
    country: str = Field(pattern=r"^[A-Z]{2}$")


class OrderItemIn(ApiModel):
    sku: str = Field(min_length=1, max_length=64)
    quantity: int = Field(gt=0, le=999)
    unit_price: Money


class OrderIn(ApiModel):
    eshop_order_id: str = Field(min_length=1, max_length=128)
    payment_method: PaymentMethod
    carrier_code: CarrierCode
    is_limited_drop: bool = False
    customer: CustomerIn
    shipping_address: Address
    billing_address: Address
    items: list[OrderItemIn] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique_skus(self) -> "OrderIn":
        if len({item.sku for item in self.items}) != len(self.items):
            raise ValueError("items must not repeat a SKU, use quantity instead")
        return self


class OrderAccepted(ApiModel):
    order_id: uuid.UUID
    order_number: str
    status: OrderStatus


class PaymentWebhook(ApiModel):
    external_id: str = Field(min_length=1, max_length=128)
    order_id: uuid.UUID
    amount: Annotated[Decimal, Field(gt=0, max_digits=10, decimal_places=2)]
    status: Literal["PAID"]


class CarrierWebhook(ApiModel):
    external_event_id: str = Field(min_length=1, max_length=128)
    tracking_number: str = Field(min_length=1, max_length=64)
    event: Literal["DELIVERED", "RETURNED"]
    occurred_at: AwareDatetime
    collected_cod_amount: Money | None = None


class WebhookResult(ApiModel):
    processed: bool


class CodSummaryOut(ApiModel):
    order_number: str
    amount: Decimal
    expires_at: datetime
