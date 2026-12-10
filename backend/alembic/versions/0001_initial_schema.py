"""initial schema"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def _enum(name: str, *values: str) -> postgresql.ENUM:
    return postgresql.ENUM(*values, name=name, create_type=False)


ENUMS = {
    enum.name: enum
    for enum in (
        _enum("user_role", "ORDER_MANAGER", "SKLADNIK", "ADMIN"),
        _enum(
            "order_status",
            "NOVA",
            "REZERVOVANA",
            "CEKA_NA_PLATBU",
            "HODNOCENA",
            "CEKA_NA_OVERENI_COD",
            "VYJIMKA",
            "SCHVALENA_K_PRIPRAVE",
            "V_PRIPRAVE",
            "VYCHYSTANO",
            "PRIPRAVENA",
            "PREDANA_DOPRAVCI",
            "DORUCENA",
            "VRACENA",
            "NEDORUCENA",
            "ZRUSENA",
        ),
        _enum("cancel_reason", "NEDOSTUPNOST", "NEZAPLACENO", "NEPOTVRZENA_DOBIRKA", "ZAMITNUTO_OM"),
        _enum("payment_method", "ONLINE", "DOBIRKA"),
        _enum("routing_path", "STP", "SMS", "VYJIMKA"),
        _enum("carrier_code", "PPL", "ZASILKOVNA", "DPD"),
        _enum("cod_status", "CEKA", "POTVRZENO", "VYPRSELO"),
        _enum("notification_channel", "EMAIL", "SMS"),
        _enum("notification_status", "ODESLANO", "CHYBA"),
        _enum("exception_type", "RIZIKO", "PLATBA_NESOULAD", "CHYBI_ZBOZI", "INTEGRACE"),
        _enum("exception_status", "OTEVRENA", "V_RESENI", "SCHVALENA", "ZAMITNUTA"),
        _enum("payment_status", "PRIJATA", "NESOULAD", "REFUNDOVANA"),
        _enum("reservation_status", "AKTIVNI", "UVOLNENA", "SPLNENA"),
        _enum(
            "job_type",
            "TM01_PAYMENT_TIMEOUT",
            "TM02_COD_TIMEOUT",
            "TM03_SLA_CHECK",
            "BOOK_CARRIER",
            "SEND_NOTIFICATION",
            "PRINT_LABEL",
            "REFUND_PAYMENT",
            "EXPORT_INVOICE",
            "GDPR_ANONYMIZE",
        ),
        _enum("job_status", "PENDING", "PROCESSING", "DONE", "CANCELLED", "FAILED"),
        _enum("packaging_type", "ENVELOPE", "BOX_S", "BOX_M", "BOX_L"),
        _enum("shipment_status", "OBJEDNANA", "ZABALENA", "PRIPRAVENA", "PREDANA", "DORUCENA", "VRACENA"),
    )
}

# Append-only audit trail (NFR-10).
AUDIT_FUNCTION = """
CREATE OR REPLACE FUNCTION forbid_audit_logs_mutation()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'Audit logs are immutable (NFR-10): % is forbidden on audit_logs', TG_OP;
END;
$$ LANGUAGE plpgsql
"""
AUDIT_TRIGGER = """
CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION forbid_audit_logs_mutation()
"""


def upgrade() -> None:
    for enum in ENUMS.values():
        enum.create(op.get_bind(), checkfirst=True)
    op.create_table(
        "customers",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("phone", sa.String(length=16), nullable=False),
        sa.Column("first_name", sa.String(length=100), nullable=False),
        sa.Column("last_name", sa.String(length=100), nullable=False),
        sa.Column("completed_orders_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("unclaimed_cod_12m_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("is_blacklisted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("last_order_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("anonymized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("completed_orders_count >= 0", name="ck_customers_completed"),
        sa.CheckConstraint("unclaimed_cod_12m_count >= 0", name="ck_customers_unclaimed"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("email"),
    )
    op.create_table(
        "processed_webhooks",
        sa.Column("webhook_source", sa.String(length=32), nullable=False),
        sa.Column("external_event_id", sa.String(length=128), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("webhook_source", "external_event_id"),
    )
    op.create_table(
        "products",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("sku", sa.String(length=64), nullable=False),
        sa.Column("ean", sa.String(length=13), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("weight_g", sa.Integer(), nullable=False),
        sa.Column("location", sa.String(length=32), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.CheckConstraint("ean ~ '^[0-9]{13}$'", name="ck_products_ean"),
        sa.CheckConstraint("weight_g > 0", name="ck_products_weight"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("ean"),
        sa.UniqueConstraint("sku"),
    )
    op.create_table(
        "risk_rules",
        sa.Column("code", sa.String(length=8), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("points", sa.Integer(), nullable=False),
        sa.Column("parameter", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=True),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.CheckConstraint("points BETWEEN 0 AND 100", name="ck_risk_rules_points"),
        sa.PrimaryKeyConstraint("code"),
    )
    op.create_table(
        "system_settings",
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("value", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("rules_version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("key"),
    )
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("full_name", sa.String(length=150), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("role", ENUMS["user_role"], nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("email"),
    )
    op.create_table(
        "yearly_sequences",
        sa.Column("sequence_name", sa.String(length=32), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("last_value", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("sequence_name", "year"),
    )
    op.create_table(
        "audit_logs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("actor_type", sa.String(length=16), nullable=False),
        sa.Column("entity_name", sa.String(length=64), nullable=False),
        sa.Column("entity_id", sa.String(length=64), nullable=False),
        sa.Column("action", sa.String(length=64), nullable=False),
        sa.Column("old_value", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=True),
        sa.Column("new_value", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=True),
        sa.Column("correlation_id", sa.String(length=64), nullable=True),
        sa.ForeignKeyConstraint(
            ["actor_user_id"],
            ["users.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_audit_logs_entity", "audit_logs", ["entity_name", "entity_id", "occurred_at"], unique=False
    )
    op.create_index("ix_audit_logs_occurred", "audit_logs", ["occurred_at"], unique=False)
    op.create_table(
        "orders",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_number", sa.String(length=16), nullable=False),
        sa.Column("eshop_order_id", sa.String(length=128), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("status", ENUMS["order_status"], nullable=False),
        sa.Column("cancel_reason", ENUMS["cancel_reason"], nullable=True),
        sa.Column("payment_method", ENUMS["payment_method"], nullable=False),
        sa.Column("routing_path", ENUMS["routing_path"], nullable=True),
        sa.Column("total_amount", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column(
            "shipping_address", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=False
        ),
        sa.Column(
            "billing_address", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=False
        ),
        sa.Column("carrier_code", ENUMS["carrier_code"], nullable=False),
        sa.Column("is_limited_drop", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("total_amount > 0", name="ck_orders_total"),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("eshop_order_id"),
        sa.UniqueConstraint("order_number"),
    )
    op.create_index("ix_orders_customer", "orders", ["customer_id"], unique=False)
    op.create_index("ix_orders_status_created", "orders", ["status", "created_at"], unique=False)
    op.create_table(
        "stock_items",
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("on_hand", sa.Integer(), nullable=False),
        sa.Column("reserved", sa.Integer(), server_default="0", nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.CheckConstraint(
            "on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand", name="ck_stock_items_invariant"
        ),
        sa.CheckConstraint("version >= 1", name="ck_stock_items_version"),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
        ),
        sa.PrimaryKeyConstraint("product_id"),
    )
    op.create_table(
        "cod_verifications",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.CHAR(length=64), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", ENUMS["cod_status"], nullable=False),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("order_id"),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_table(
        "invoices",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("invoice_number", sa.String(length=16), nullable=False),
        sa.Column("issue_date", sa.Date(), nullable=False),
        sa.Column("tax_date", sa.Date(), nullable=False),
        sa.Column("total_amount", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column("pdf_bytes", sa.LargeBinary(), nullable=False),
        sa.Column("isdoc_xml", sa.Text(), nullable=False),
        sa.Column("exported_to_accounting", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("invoice_number"),
        sa.UniqueConstraint("order_id"),
    )
    op.create_table(
        "notifications",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("channel", ENUMS["notification_channel"], nullable=False),
        sa.Column("template_code", sa.String(length=64), nullable=False),
        sa.Column("recipient", sa.String(length=254), nullable=False),
        sa.Column("status", ENUMS["notification_status"], nullable=False),
        sa.Column("error_detail", sa.Text(), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_notifications_order", "notifications", ["order_id"], unique=False)
    op.create_table(
        "order_exceptions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("exception_type", ENUMS["exception_type"], nullable=False),
        sa.Column("status", ENUMS["exception_status"], nullable=False),
        sa.Column("assignee_id", sa.Uuid(), nullable=True),
        sa.Column("rejection_reason", sa.Text(), nullable=True),
        sa.Column(
            "contacts",
            postgresql.JSONB(none_as_null=True, astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("sla_due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sla_breached_notified", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status <> 'ZAMITNUTA' OR length(btrim(coalesce(rejection_reason, ''))) > 0",
            name="ck_order_exceptions_reason",
        ),
        sa.ForeignKeyConstraint(
            ["assignee_id"],
            ["users.id"],
        ),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_order_exceptions_order", "order_exceptions", ["order_id"], unique=False)
    op.create_index(
        "ix_order_exceptions_status_created", "order_exceptions", ["status", "created_at"], unique=False
    )
    op.create_table(
        "order_items",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column("scanned_quantity", sa.Integer(), server_default="0", nullable=False),
        sa.CheckConstraint("quantity > 0", name="ck_order_items_quantity"),
        sa.CheckConstraint(
            "scanned_quantity >= 0 AND scanned_quantity <= quantity", name="ck_order_items_scanned"
        ),
        sa.CheckConstraint("unit_price >= 0", name="ck_order_items_price"),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_order_items_order", "order_items", ["order_id"], unique=False)
    op.create_table(
        "payments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("payment_type", ENUMS["payment_method"], nullable=False),
        sa.Column("amount", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column("status", ENUMS["payment_status"], nullable=False),
        sa.Column("external_id", sa.String(length=128), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("external_id"),
    )
    op.create_index("ix_payments_order", "payments", ["order_id"], unique=False)
    op.create_table(
        "reservations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("status", ENUMS["reservation_status"], nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("quantity > 0", name="ck_reservations_quantity"),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_reservations_order", "reservations", ["order_id"], unique=False)
    op.create_table(
        "risk_assessments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("score", sa.Integer(), nullable=False),
        sa.Column("routing_path", ENUMS["routing_path"], nullable=False),
        sa.Column(
            "applied_rules", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=False
        ),
        sa.Column("rules_version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("score BETWEEN 0 AND 100", name="ck_risk_assessments_score"),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("order_id"),
    )
    op.create_table(
        "scheduled_jobs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("job_type", ENUMS["job_type"], nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=True),
        sa.Column("dedup_key", sa.String(length=128), nullable=True),
        sa.Column("payload", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=False),
        sa.Column("status", ENUMS["job_status"], nullable=False),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("max_attempts", sa.Integer(), server_default="3", nullable=False),
        sa.Column("run_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("dedup_key"),
    )
    op.create_index(
        "ix_scheduled_jobs_due",
        "scheduled_jobs",
        ["status", "run_at"],
        unique=False,
        postgresql_where=sa.text("status = 'PENDING'"),
    )
    op.create_index("ix_scheduled_jobs_order", "scheduled_jobs", ["order_id"], unique=False)
    op.create_table(
        "shipments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("carrier_code", ENUMS["carrier_code"], nullable=False),
        sa.Column("tracking_number", sa.String(length=64), nullable=True),
        sa.Column("label_data", sa.LargeBinary(), nullable=True),
        sa.Column("label_format", sa.String(length=8), nullable=True),
        sa.Column("label_printed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("packaging_type", ENUMS["packaging_type"], nullable=True),
        sa.Column("weight_g", sa.Integer(), nullable=True),
        sa.Column("cod_amount", sa.Numeric(precision=10, scale=2), nullable=True),
        sa.Column("status", ENUMS["shipment_status"], nullable=False),
        sa.Column("handover_protocol_id", sa.Uuid(), nullable=True),
        sa.Column("handed_over_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("delivered_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["orders.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("order_id"),
        sa.UniqueConstraint("tracking_number"),
    )
    op.create_index("ix_shipments_carrier_status", "shipments", ["carrier_code", "status"], unique=False)
    op.execute(AUDIT_FUNCTION)
    op.execute(AUDIT_TRIGGER)


def downgrade() -> None:
    op.drop_index("ix_shipments_carrier_status", table_name="shipments")
    op.drop_table("shipments")
    op.drop_index("ix_scheduled_jobs_order", table_name="scheduled_jobs")
    op.drop_index(
        "ix_scheduled_jobs_due", table_name="scheduled_jobs", postgresql_where=sa.text("status = 'PENDING'")
    )
    op.drop_table("scheduled_jobs")
    op.drop_table("risk_assessments")
    op.drop_index("ix_reservations_order", table_name="reservations")
    op.drop_table("reservations")
    op.drop_index("ix_payments_order", table_name="payments")
    op.drop_table("payments")
    op.drop_index("ix_order_items_order", table_name="order_items")
    op.drop_table("order_items")
    op.drop_index("ix_order_exceptions_status_created", table_name="order_exceptions")
    op.drop_index("ix_order_exceptions_order", table_name="order_exceptions")
    op.drop_table("order_exceptions")
    op.drop_index("ix_notifications_order", table_name="notifications")
    op.drop_table("notifications")
    op.drop_table("invoices")
    op.drop_table("cod_verifications")
    op.drop_table("stock_items")
    op.drop_index("ix_orders_status_created", table_name="orders")
    op.drop_index("ix_orders_customer", table_name="orders")
    op.drop_table("orders")
    op.drop_index("ix_audit_logs_occurred", table_name="audit_logs")
    op.drop_index("ix_audit_logs_entity", table_name="audit_logs")
    op.drop_table("audit_logs")
    op.drop_table("yearly_sequences")
    op.drop_table("users")
    op.drop_table("system_settings")
    op.drop_table("risk_rules")
    op.drop_table("products")
    op.drop_table("processed_webhooks")
    op.drop_table("customers")
    op.execute("DROP FUNCTION forbid_audit_logs_mutation")
    for enum in ENUMS.values():
        enum.drop(op.get_bind(), checkfirst=True)
