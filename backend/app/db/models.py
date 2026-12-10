"""16 domain entities and 4 system tables (spec section 5)."""

import uuid
from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    CHAR,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    LargeBinary,
    Numeric,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from app.clock import audit_now, utcnow
from app.domain import enums as e

Json = dict[str, Any]


class Base(DeclarativeBase):
    type_annotation_map = {  # noqa: RUF012
        datetime: DateTime(timezone=True),
        Decimal: Numeric(10, 2),
        Json: JSONB(none_as_null=True),
        list[Json]: JSONB(none_as_null=True),
    }


def pg_enum(cls: type[StrEnum], name: str) -> Enum:
    return Enum(cls, name=name, values_callable=lambda members: [m.value for m in members])


ORDER_STATUS = pg_enum(e.OrderStatus, "order_status")
CANCEL_REASON = pg_enum(e.CancelReason, "cancel_reason")
PAYMENT_METHOD = pg_enum(e.PaymentMethod, "payment_method")
ROUTING_PATH = pg_enum(e.RoutingPath, "routing_path")
CARRIER_CODE = pg_enum(e.CarrierCode, "carrier_code")


class Customer(Base):
    __tablename__ = "customers"
    __table_args__ = (
        CheckConstraint("completed_orders_count >= 0", name="ck_customers_completed"),
        CheckConstraint("unclaimed_cod_12m_count >= 0", name="ck_customers_unclaimed"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    phone: Mapped[str] = mapped_column(String(16))
    first_name: Mapped[str] = mapped_column(String(100))
    last_name: Mapped[str] = mapped_column(String(100))
    completed_orders_count: Mapped[int] = mapped_column(default=0, server_default="0")
    unclaimed_cod_12m_count: Mapped[int] = mapped_column(default=0, server_default="0")
    is_blacklisted: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    last_order_at: Mapped[datetime | None]
    anonymized_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class Product(Base):
    __tablename__ = "products"
    __table_args__ = (
        CheckConstraint("weight_g > 0", name="ck_products_weight"),
        CheckConstraint("ean ~ '^[0-9]{13}$'", name="ck_products_ean"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    sku: Mapped[str] = mapped_column(String(64), unique=True)
    ean: Mapped[str] = mapped_column(String(13), unique=True)
    name: Mapped[str] = mapped_column(String(200))
    weight_g: Mapped[int]
    location: Mapped[str] = mapped_column(String(32))
    is_active: Mapped[bool] = mapped_column(default=True, server_default=text("true"))


class StockItem(Base):
    __tablename__ = "stock_items"
    __table_args__ = (
        CheckConstraint(
            "on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand", name="ck_stock_items_invariant"
        ),
        CheckConstraint("version >= 1", name="ck_stock_items_version"),
    )
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"), primary_key=True)
    on_hand: Mapped[int]
    reserved: Mapped[int] = mapped_column(default=0, server_default="0")
    version: Mapped[int] = mapped_column(default=1, server_default="1")

    @property
    def available(self) -> int:
        return self.on_hand - self.reserved


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        CheckConstraint("total_amount > 0", name="ck_orders_total"),
        Index("ix_orders_status_created", "status", "created_at"),
        Index("ix_orders_customer", "customer_id"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_number: Mapped[str] = mapped_column(String(16), unique=True)
    eshop_order_id: Mapped[str] = mapped_column(String(128), unique=True)
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"))
    status: Mapped[e.OrderStatus] = mapped_column(ORDER_STATUS)
    cancel_reason: Mapped[e.CancelReason | None] = mapped_column(CANCEL_REASON)
    payment_method: Mapped[e.PaymentMethod] = mapped_column(PAYMENT_METHOD)
    routing_path: Mapped[e.RoutingPath | None] = mapped_column(ROUTING_PATH)
    total_amount: Mapped[Decimal]
    shipping_address: Mapped[Json]
    billing_address: Mapped[Json]
    carrier_code: Mapped[e.CarrierCode] = mapped_column(CARRIER_CODE)
    is_limited_drop: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)

    customer: Mapped[Customer] = relationship(lazy="raise")
    items: Mapped[list["OrderItem"]] = relationship(lazy="raise", back_populates="order")


class OrderItem(Base):
    __tablename__ = "order_items"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_order_items_quantity"),
        CheckConstraint("unit_price >= 0", name="ck_order_items_price"),
        CheckConstraint(
            "scanned_quantity >= 0 AND scanned_quantity <= quantity", name="ck_order_items_scanned"
        ),
        Index("ix_order_items_order", "order_id"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"))
    quantity: Mapped[int]
    unit_price: Mapped[Decimal]
    scanned_quantity: Mapped[int] = mapped_column(default=0, server_default="0")

    order: Mapped[Order] = relationship(lazy="raise", back_populates="items")
    product: Mapped[Product] = relationship(lazy="raise")


class Reservation(Base):
    __tablename__ = "reservations"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_reservations_quantity"),
        Index("ix_reservations_order", "order_id"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"))
    quantity: Mapped[int]
    status: Mapped[e.ReservationStatus] = mapped_column(pg_enum(e.ReservationStatus, "reservation_status"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class Payment(Base):
    __tablename__ = "payments"
    __table_args__ = (Index("ix_payments_order", "order_id"),)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"))
    payment_type: Mapped[e.PaymentMethod] = mapped_column(PAYMENT_METHOD)
    amount: Mapped[Decimal]
    status: Mapped[e.PaymentStatus] = mapped_column(pg_enum(e.PaymentStatus, "payment_status"))
    external_id: Mapped[str] = mapped_column(String(128), unique=True)
    received_at: Mapped[datetime] = mapped_column(default=utcnow)


class CodVerification(Base):
    __tablename__ = "cod_verifications"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"), unique=True)
    token_hash: Mapped[str] = mapped_column(CHAR(64), unique=True)
    sent_at: Mapped[datetime]
    expires_at: Mapped[datetime]
    status: Mapped[e.CodStatus] = mapped_column(pg_enum(e.CodStatus, "cod_status"))
    confirmed_at: Mapped[datetime | None]


class RiskAssessment(Base):
    __tablename__ = "risk_assessments"
    __table_args__ = (CheckConstraint("score BETWEEN 0 AND 100", name="ck_risk_assessments_score"),)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"), unique=True)
    score: Mapped[int]
    routing_path: Mapped[e.RoutingPath] = mapped_column(ROUTING_PATH)
    applied_rules: Mapped[list[Json]]
    rules_version: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class RiskRule(Base):
    __tablename__ = "risk_rules"
    __table_args__ = (CheckConstraint("points BETWEEN 0 AND 100", name="ck_risk_rules_points"),)
    code: Mapped[str] = mapped_column(String(8), primary_key=True)
    description: Mapped[str] = mapped_column(Text)
    points: Mapped[int]
    parameter: Mapped[Json | None]
    is_active: Mapped[bool] = mapped_column(default=True, server_default=text("true"))


class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    full_name: Mapped[str] = mapped_column(String(150))
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    role: Mapped[e.Role] = mapped_column(pg_enum(e.Role, "user_role"))
    is_active: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class OrderException(Base):
    __tablename__ = "order_exceptions"
    __table_args__ = (
        CheckConstraint(
            "status <> 'ZAMITNUTA' OR length(btrim(coalesce(rejection_reason, ''))) > 0",
            name="ck_order_exceptions_reason",
        ),
        Index("ix_order_exceptions_status_created", "status", "created_at"),
        Index("ix_order_exceptions_order", "order_id"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"))
    exception_type: Mapped[e.ExceptionType] = mapped_column(pg_enum(e.ExceptionType, "exception_type"))
    status: Mapped[e.ExceptionStatus] = mapped_column(pg_enum(e.ExceptionStatus, "exception_status"))
    assignee_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    rejection_reason: Mapped[str | None] = mapped_column(Text)
    contacts: Mapped[list[Json]] = mapped_column(default=list, server_default=text("'[]'::jsonb"))
    sla_due_at: Mapped[datetime]
    sla_breached_notified: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    version: Mapped[int] = mapped_column(default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    resolved_at: Mapped[datetime | None]

    order: Mapped[Order] = relationship(lazy="raise")
    assignee: Mapped[User | None] = relationship(lazy="raise")


class Shipment(Base):
    __tablename__ = "shipments"
    __table_args__ = (Index("ix_shipments_carrier_status", "carrier_code", "status"),)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"), unique=True)
    carrier_code: Mapped[e.CarrierCode] = mapped_column(CARRIER_CODE)
    tracking_number: Mapped[str | None] = mapped_column(String(64), unique=True)
    label_data: Mapped[bytes | None] = mapped_column(LargeBinary)
    label_format: Mapped[str | None] = mapped_column(String(8))
    label_printed: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    packaging_type: Mapped[e.PackagingType | None] = mapped_column(pg_enum(e.PackagingType, "packaging_type"))
    weight_g: Mapped[int | None]
    cod_amount: Mapped[Decimal | None]
    status: Mapped[e.ShipmentStatus] = mapped_column(pg_enum(e.ShipmentStatus, "shipment_status"))
    handover_protocol_id: Mapped[uuid.UUID | None]
    handed_over_at: Mapped[datetime | None]
    delivered_at: Mapped[datetime | None]

    order: Mapped[Order] = relationship(lazy="raise")


class Invoice(Base):
    __tablename__ = "invoices"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"), unique=True)
    invoice_number: Mapped[str] = mapped_column(String(16), unique=True)
    issue_date: Mapped[date]
    tax_date: Mapped[date]
    total_amount: Mapped[Decimal]
    pdf_bytes: Mapped[bytes] = mapped_column(LargeBinary)
    isdoc_xml: Mapped[str] = mapped_column(Text)
    exported_to_accounting: Mapped[bool] = mapped_column(default=False, server_default=text("false"))


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (Index("ix_notifications_order", "order_id"),)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id"))
    channel: Mapped[e.NotificationChannel] = mapped_column(
        pg_enum(e.NotificationChannel, "notification_channel")
    )
    template_code: Mapped[str] = mapped_column(String(64))
    recipient: Mapped[str] = mapped_column(String(254))
    status: Mapped[e.NotificationStatus] = mapped_column(pg_enum(e.NotificationStatus, "notification_status"))
    error_detail: Mapped[str | None] = mapped_column(Text)
    sent_at: Mapped[datetime] = mapped_column(default=utcnow)


class AuditLog(Base):
    """Append-only: a database trigger rejects UPDATE and DELETE (NFR-10)."""

    __tablename__ = "audit_logs"
    __table_args__ = (
        Index("ix_audit_logs_entity", "entity_name", "entity_id", "occurred_at"),
        Index("ix_audit_logs_occurred", "occurred_at"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # Python-side default keeps records of one transaction in chronological order.
    occurred_at: Mapped[datetime] = mapped_column(default=audit_now, server_default=text("now()"))
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    actor_type: Mapped[str] = mapped_column(String(16))
    entity_name: Mapped[str] = mapped_column(String(64))
    entity_id: Mapped[str] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(64))
    old_value: Mapped[Json | None]
    new_value: Mapped[Json | None]
    correlation_id: Mapped[str | None] = mapped_column(String(64))

    actor: Mapped[User | None] = relationship(lazy="raise")


class SystemSetting(Base):
    __tablename__ = "system_settings"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any] = mapped_column(JSONB)
    rules_version: Mapped[int] = mapped_column(default=1, server_default="1")
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class ScheduledJob(Base):
    """Transactional outbox and durable timers."""

    __tablename__ = "scheduled_jobs"
    __table_args__ = (
        Index("ix_scheduled_jobs_due", "status", "run_at", postgresql_where=text("status = 'PENDING'")),
        Index("ix_scheduled_jobs_order", "order_id"),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    job_type: Mapped[e.JobType] = mapped_column(pg_enum(e.JobType, "job_type"))
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orders.id"))
    dedup_key: Mapped[str | None] = mapped_column(String(128), unique=True)
    payload: Mapped[Json] = mapped_column(default=dict)
    status: Mapped[e.JobStatus] = mapped_column(
        pg_enum(e.JobStatus, "job_status"), default=e.JobStatus.PENDING
    )
    attempts: Mapped[int] = mapped_column(default=0, server_default="0")
    max_attempts: Mapped[int] = mapped_column(default=3, server_default="3")
    run_at: Mapped[datetime]
    last_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class YearlySequence(Base):
    __tablename__ = "yearly_sequences"
    sequence_name: Mapped[str] = mapped_column(String(32), primary_key=True)
    year: Mapped[int] = mapped_column(primary_key=True)
    last_value: Mapped[int]


class ProcessedWebhook(Base):
    __tablename__ = "processed_webhooks"
    webhook_source: Mapped[str] = mapped_column(String(32), primary_key=True)
    external_event_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    received_at: Mapped[datetime] = mapped_column(default=utcnow)
