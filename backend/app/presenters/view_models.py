"""View models for the internal web app. See docs/api-contract.md."""

import uuid
from datetime import date, datetime, time
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import Field, field_validator, model_validator

from app.db.models import AuditLog, Order, OrderException, OrderItem, RiskAssessment, Shipment
from app.domain import enums as e
from app.domain.enums import OPEN_EXCEPTION_STATUSES
from app.presenters.schemas import Address, ApiModel, LowerEmail, Phone


class Page[T](ApiModel):
    items: list[T]
    total: int
    page: int
    page_size: int


class LoginIn(ApiModel):
    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=200)


class UserOut(ApiModel):
    id: uuid.UUID
    full_name: str
    email: str
    role: e.Role


class SessionOut(ApiModel):
    user: UserOut
    csrf_token: str


# --- Orders and exceptions -------------------------------------------------


class OrderRow(ApiModel):
    id: uuid.UUID
    order_number: str
    eshop_order_id: str
    status: e.OrderStatus
    cancel_reason: e.CancelReason | None
    payment_method: e.PaymentMethod
    routing_path: e.RoutingPath | None
    total_amount: Decimal
    carrier_code: e.CarrierCode
    customer_name: str
    created_at: datetime

    @classmethod
    def fields_from(cls, order: Order) -> dict[str, Any]:
        names = [name for name in OrderRow.model_fields if name != "customer_name"]
        customer = order.customer
        return {name: getattr(order, name) for name in names} | {
            "customer_name": f"{customer.first_name} {customer.last_name}"
        }

    @classmethod
    def from_order(cls, order: Order) -> "OrderRow":
        return cls(**cls.fields_from(order))


class CustomerOut(ApiModel):
    first_name: str
    last_name: str
    email: str
    phone: str


class OrderItemOut(ApiModel):
    id: uuid.UUID
    sku: str
    ean: str
    name: str
    location: str
    quantity: int
    unit_price: Decimal
    scanned_quantity: int


class PaymentOut(ApiModel):
    id: uuid.UUID
    payment_type: e.PaymentMethod
    amount: Decimal
    status: e.PaymentStatus
    external_id: str
    received_at: datetime


class AppliedRuleOut(ApiModel):
    code: str
    description: str
    points: int


class RiskOut(ApiModel):
    score: int
    routing_path: e.RoutingPath
    rules_version: int
    applied_rules: list[AppliedRuleOut]


class ShipmentOut(ApiModel):
    carrier_code: e.CarrierCode
    tracking_number: str | None
    status: e.ShipmentStatus
    label_printed: bool
    handed_over_at: datetime | None
    delivered_at: datetime | None


class NotificationOut(ApiModel):
    id: uuid.UUID
    channel: e.NotificationChannel
    template_code: str
    recipient: str
    status: e.NotificationStatus
    error_detail: str | None
    sent_at: datetime


class HistoryOut(ApiModel):
    occurred_at: datetime
    action: str
    old_status: str | None
    new_status: str | None
    actor: str

    @classmethod
    def from_log(cls, log: AuditLog) -> "HistoryOut":
        is_transition = log.action in ("CREATED", "STATUS_CHANGE")
        return cls(
            occurred_at=log.occurred_at,
            action=log.action,
            old_status=(log.old_value or {}).get("status") if is_transition else None,
            new_status=(log.new_value or {}).get("status") if is_transition else None,
            actor=log.actor.full_name if log.actor else log.actor_type,
        )


class OrderDetail(OrderRow):
    is_limited_drop: bool
    customer: CustomerOut
    shipping_address: Address
    billing_address: Address
    items: list[OrderItemOut]
    payments: list[PaymentOut]
    risk: RiskOut | None
    shipment: ShipmentOut | None
    invoice_number: str | None
    notifications: list[NotificationOut]
    history: list[HistoryOut]


def order_item(item: OrderItem) -> OrderItemOut:
    product = item.product
    return OrderItemOut(
        id=item.id,
        sku=product.sku,
        ean=product.ean,
        name=product.name,
        location=product.location,
        quantity=item.quantity,
        unit_price=item.unit_price,
        scanned_quantity=item.scanned_quantity,
    )


class ExceptionRow(ApiModel):
    id: uuid.UUID
    order_id: uuid.UUID
    order_number: str
    total_amount: Decimal
    risk_score: int | None
    exception_type: e.ExceptionType
    status: e.ExceptionStatus
    assignee_id: uuid.UUID | None
    assignee_name: str | None
    created_at: datetime
    sla_due_at: datetime
    sla_breached: bool
    version: int

    @staticmethod
    def fields_from(item: OrderException, score: int | None, now: datetime) -> dict[str, Any]:
        names = (
            "id",
            "order_id",
            "exception_type",
            "status",
            "assignee_id",
            "created_at",
            "sla_due_at",
            "version",
        )
        # A resolved exception is judged by when it was resolved.
        end = now if item.status in OPEN_EXCEPTION_STATUSES else (item.resolved_at or now)
        return {name: getattr(item, name) for name in names} | {
            "order_number": item.order.order_number,
            "total_amount": item.order.total_amount,
            "risk_score": score,
            "assignee_name": item.assignee.full_name if item.assignee else None,
            "sla_breached": end > item.sla_due_at,
        }


class ContactOut(ApiModel):
    channel: str
    outcome: str
    note: str
    timestamp: datetime
    author: str


class IntegrationErrorOut(ApiModel):
    job_type: e.JobType
    last_error: str | None
    attempts: int


class CustomerHistoryOut(ApiModel):
    completed_orders: int
    unclaimed_cod_12m: int = Field(alias="unclaimedCod12m")
    is_blacklisted: bool


class ExceptionDetail(ExceptionRow):
    rejection_reason: str | None
    resolved_at: datetime | None
    contacts: list[ContactOut]
    integration_errors: list[IntegrationErrorOut]
    order: OrderDetail
    customer_history: CustomerHistoryOut


class ClaimIn(ApiModel):
    version: int


class ContactIn(ApiModel):
    channel: Literal["PHONE", "EMAIL"]
    outcome: str = Field(min_length=1, max_length=200)
    note: str = Field(default="", max_length=2000)


class RejectIn(ApiModel):
    reason: str = Field(min_length=1, max_length=1000)


class KpiDay(ApiModel):
    date: date
    stp: int
    sms: int
    exception: int


class Kpi(ApiModel):
    total_routed: int
    stp_percent: float
    sms_percent: float
    exception_percent: float
    average_lead_time_minutes: float | None
    handed_over_count: int
    daily: list[KpiDay]


def risk_view(assessment: RiskAssessment | None) -> RiskOut | None:
    return RiskOut.model_validate(assessment) if assessment else None


# --- Warehouse ---------------------------------------------------------------


class PickingItem(ApiModel):
    id: uuid.UUID
    sku: str
    ean: str
    name: str
    location: str
    quantity: int
    scanned_quantity: int


class PickingOrder(ApiModel):
    order_id: uuid.UUID
    order_number: str
    created_at: datetime
    is_limited_drop: bool
    items: list[PickingItem]
    waiting_count: int


class ScanIn(ApiModel):
    ean: str = Field(min_length=1, max_length=64)


class MissingIn(ApiModel):
    item_id: uuid.UUID


class PackIn(ApiModel):
    packaging_type: e.PackagingType
    weight_g: int = Field(gt=0, le=100_000)
    confirm_deviation: bool = False


class PackingItem(ApiModel):
    sku: str
    name: str
    quantity: int


LabelState = Literal["NOT_PACKED", "WAITING_FOR_LABEL", "PRINTING", "PRINTED", "PRINT_FAILED"]


def label_state(shipment: Shipment, print_failed: bool) -> LabelState:
    if shipment.label_printed:
        return "PRINTED"
    if shipment.status is e.ShipmentStatus.OBJEDNANA:
        return "NOT_PACKED"
    if shipment.label_data is None:
        return "WAITING_FOR_LABEL"
    return "PRINT_FAILED" if print_failed else "PRINTING"


class PackingOrder(ApiModel):
    order_id: uuid.UUID
    order_number: str
    order_status: e.OrderStatus
    carrier_code: e.CarrierCode
    expected_weight_g: int
    packaging_type: e.PackagingType | None
    weight_g: int | None
    tracking_number: str | None
    label_state: LabelState
    items: list[PackingItem]


class ParcelScanIn(ApiModel):
    tracking_number: str = Field(min_length=1, max_length=64)


class HandoverIn(ApiModel):
    tracking_numbers: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(
        min_length=1, max_length=500
    )


class HandoverOut(ApiModel):
    protocol_id: uuid.UUID
    count: int


class Parcel(ApiModel):
    order_id: uuid.UUID
    order_number: str
    tracking_number: str
    carrier_code: e.CarrierCode
    weight_g: int | None
    cod_amount: Decimal | None


class ReturnScanIn(ApiModel):
    code: str = Field(min_length=1, max_length=64)


class ReturnItem(ApiModel):
    id: uuid.UUID
    sku: str
    ean: str
    name: str
    quantity: int


class ReturnOrder(ApiModel):
    order_id: uuid.UUID
    order_number: str
    tracking_number: str | None
    order_status: e.OrderStatus
    payment_method: e.PaymentMethod
    needs_manual_intake: bool
    items: list[ReturnItem]


class InspectionItemIn(ApiModel):
    item_id: uuid.UUID
    undamaged: int = Field(ge=0)
    damaged: int = Field(ge=0)


class InspectionIn(ApiModel):
    items: list[InspectionItemIn] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_items(self) -> "InspectionIn":
        if len({item.item_id for item in self.items}) != len(self.items):
            raise ValueError("items must not repeat")
        return self


# --- Administration ----------------------------------------------------------


class RuleIn(ApiModel):
    points: int = Field(ge=0, le=100)
    is_active: bool
    parameter: dict[str, Any] | None = None


class RuleOut(RuleIn):
    code: str
    description: str


class WorkingHoursIn(ApiModel):
    days: list[Annotated[int, Field(ge=0, le=6)]] = Field(min_length=1)
    start: str
    end: str

    @field_validator("days")
    @classmethod
    def sort_days(cls, days: list[int]) -> list[int]:
        return sorted(set(days))

    @field_validator("start", "end")
    @classmethod
    def check_time(cls, value: str) -> str:
        return time.fromisoformat(value).strftime("%H:%M")

    @model_validator(mode="after")
    def check_range(self) -> "WorkingHoursIn":
        if self.start >= self.end:
            raise ValueError("start must be before end")
        return self


class BlacklistIn(ApiModel):
    emails: list[LowerEmail]
    phones: list[Phone]


class SettingsIn(ApiModel):
    threshold_sms: int = Field(ge=0, le=100)
    threshold_exception: int = Field(ge=0, le=100)
    tm01_minutes: int = Field(gt=0, le=10_080, alias="tm01Minutes")
    tm02_minutes: int = Field(gt=0, le=10_080, alias="tm02Minutes")
    tm03_work_hours: float = Field(gt=0, le=200, alias="tm03WorkHours")
    working_hours: WorkingHoursIn
    blacklist: BlacklistIn

    @field_validator("threshold_exception")
    @classmethod
    def check_thresholds(cls, value: int, info: Any) -> int:  # noqa: ANN401 - pydantic validation info
        if value < info.data.get("threshold_sms", 0):
            raise ValueError("must not be lower than thresholdSms")
        return value


class SettingsUpdateIn(SettingsIn):
    rules_version: int


class ConfigOut(ApiModel):
    rules_version: int
    rules: list[RuleOut]
    settings: SettingsIn


class AuditRow(ApiModel):
    id: uuid.UUID
    occurred_at: datetime
    actor_type: str
    actor_name: str | None
    entity_name: str
    entity_id: str
    action: str
    old_value: dict[str, Any] | None
    new_value: dict[str, Any] | None
    correlation_id: str | None

    @classmethod
    def from_log(cls, log: AuditLog) -> "AuditRow":
        names = [name for name in cls.model_fields if name != "actor_name"]
        return cls(
            **{name: getattr(log, name) for name in names},
            actor_name=log.actor.full_name if log.actor else None,
        )
