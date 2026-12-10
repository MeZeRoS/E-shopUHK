"""Read side: loads data and hands it to the view models. Never changes state."""

import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload

from app.clock import PRAGUE
from app.db import models as m
from app.db.repositories.orders import get_order_full
from app.domain import enums as e
from app.domain.exceptions import ConflictError, NotFoundError, ValidationFailedError
from app.presenters import view_models as vm
from app.presenters.formatting import format_datetime
from app.presenters.invoices import ProtocolRow, render_protocol
from app.presenters.schemas import Address
from app.services.warehouse import expected_weight


@dataclass(frozen=True)
class Paging:
    page: int
    page_size: int

    @property
    def offset(self) -> int:
        return (self.page - 1) * self.page_size


def day_range(date_from: date | None, date_to: date | None) -> tuple[datetime | None, datetime | None]:
    """Inclusive Prague days as a half-open UTC range."""
    for field, day in (("dateFrom", date_from), ("dateTo", date_to)):
        # The first and last year cannot be converted to UTC or extended by a day.
        if day and day.year in (date.min.year, date.max.year):
            raise ValidationFailedError("Date is out of range", field=field)
    if date_from and date_to and date_from > date_to:
        raise ValidationFailedError("dateFrom must not be after dateTo", field="dateFrom")
    start = datetime.combine(date_from, time(0), PRAGUE) if date_from else None
    end = datetime.combine(date_to + timedelta(days=1), time(0), PRAGUE) if date_to else None
    return start, end


def _created_between(statement: Select[Any], start: datetime | None, end: datetime | None) -> Select[Any]:
    if start:
        statement = statement.where(m.Order.created_at >= start)
    if end:
        statement = statement.where(m.Order.created_at < end)
    return statement


async def _count(session: AsyncSession, statement: Select[Any]) -> int:
    subquery = statement.order_by(None).subquery()
    return await session.scalar(select(func.count()).select_from(subquery)) or 0


# --- Orders --------------------------------------------------------------------


async def list_orders(
    session: AsyncSession,
    paging: Paging,
    status: e.OrderStatus | None,
    payment_method: e.PaymentMethod | None,
    date_from: date | None,
    date_to: date | None,
    search: str | None,
) -> vm.Page[vm.OrderRow]:
    statement = _created_between(select(m.Order), *day_range(date_from, date_to))
    if status:
        statement = statement.where(m.Order.status == status)
    if payment_method:
        statement = statement.where(m.Order.payment_method == payment_method)
    if search and search.strip():
        statement = statement.where(m.Order.order_number.contains(search.strip(), autoescape=True))
    total = await _count(session, statement)
    rows = await session.scalars(
        statement.options(joinedload(m.Order.customer))
        .order_by(m.Order.created_at.desc(), m.Order.order_number.desc())
        .offset(paging.offset)
        .limit(paging.page_size)
    )
    return vm.Page(
        items=[vm.OrderRow.from_order(order) for order in rows],
        total=total,
        page=paging.page,
        page_size=paging.page_size,
    )


async def order_detail(session: AsyncSession, order_id: uuid.UUID) -> vm.OrderDetail:
    order = await get_order_full(session, order_id)
    payments = await session.scalars(
        select(m.Payment).where(m.Payment.order_id == order_id).order_by(m.Payment.received_at)
    )
    assessment = await session.scalar(select(m.RiskAssessment).where(m.RiskAssessment.order_id == order_id))
    shipment = await session.scalar(select(m.Shipment).where(m.Shipment.order_id == order_id))
    invoice_number = await session.scalar(
        select(m.Invoice.invoice_number).where(m.Invoice.order_id == order_id)
    )
    notifications = await session.scalars(
        select(m.Notification).where(m.Notification.order_id == order_id).order_by(m.Notification.sent_at)
    )
    history = await session.scalars(
        select(m.AuditLog)
        .where(m.AuditLog.entity_name == "Order", m.AuditLog.entity_id == str(order_id))
        .options(joinedload(m.AuditLog.actor))
        .order_by(m.AuditLog.occurred_at)
    )
    return vm.OrderDetail(
        **vm.OrderRow.fields_from(order),
        is_limited_drop=order.is_limited_drop,
        customer=vm.CustomerOut.model_validate(order.customer),
        shipping_address=Address.model_validate(order.shipping_address),
        billing_address=Address.model_validate(order.billing_address),
        items=[vm.order_item(item) for item in order.items],
        payments=[vm.PaymentOut.model_validate(payment) for payment in payments],
        risk=vm.risk_view(assessment),
        shipment=vm.ShipmentOut.model_validate(shipment) if shipment else None,
        invoice_number=invoice_number,
        notifications=[vm.NotificationOut.model_validate(item) for item in notifications],
        history=[vm.HistoryOut.from_log(log) for log in history],
    )


async def invoice_pdf(session: AsyncSession, order_id: uuid.UUID) -> tuple[str, bytes]:
    invoice = await session.scalar(select(m.Invoice).where(m.Invoice.order_id == order_id))
    if invoice is None:
        raise NotFoundError("The order has no invoice")
    return invoice.invoice_number, invoice.pdf_bytes


# --- Exceptions ------------------------------------------------------------------


async def list_exceptions(session: AsyncSession, paging: Paging, now: datetime) -> vm.Page[vm.ExceptionRow]:
    statement = select(m.OrderException).where(m.OrderException.status.in_(e.OPEN_EXCEPTION_STATUSES))
    total = await _count(session, statement)
    rows = await session.execute(
        statement.outerjoin(m.RiskAssessment, m.RiskAssessment.order_id == m.OrderException.order_id)
        .add_columns(m.RiskAssessment.score)
        .options(joinedload(m.OrderException.order), joinedload(m.OrderException.assignee))
        .order_by(m.OrderException.created_at, m.OrderException.id)
        .offset(paging.offset)
        .limit(paging.page_size)
    )
    return vm.Page(
        items=[vm.ExceptionRow(**vm.ExceptionRow.fields_from(item, score, now)) for item, score in rows],
        total=total,
        page=paging.page,
        page_size=paging.page_size,
    )


async def exception_detail(
    session: AsyncSession, exception_id: uuid.UUID, now: datetime
) -> vm.ExceptionDetail:
    item = await session.scalar(
        select(m.OrderException)
        .where(m.OrderException.id == exception_id)
        .options(joinedload(m.OrderException.order), joinedload(m.OrderException.assignee))
        .execution_options(populate_existing=True)
    )
    if item is None:
        raise NotFoundError("Exception not found")
    order = await order_detail(session, item.order_id)
    customer = (
        await session.scalars(select(m.Customer).where(m.Customer.id == item.order.customer_id))
    ).one()
    failures = await session.scalars(
        select(m.ScheduledJob)
        .where(m.ScheduledJob.order_id == item.order_id, m.ScheduledJob.status == e.JobStatus.FAILED)
        .order_by(m.ScheduledJob.created_at)
    )
    return vm.ExceptionDetail(
        **vm.ExceptionRow.fields_from(item, order.risk.score if order.risk else None, now),
        rejection_reason=item.rejection_reason,
        resolved_at=item.resolved_at,
        contacts=[vm.ContactOut.model_validate(contact) for contact in item.contacts],
        integration_errors=[vm.IntegrationErrorOut.model_validate(job) for job in failures],
        order=order,
        customer_history=vm.CustomerHistoryOut(
            completed_orders=customer.completed_orders_count,
            unclaimed_cod_12m=customer.unclaimed_cod_12m_count,
            is_blacklisted=customer.is_blacklisted,
        ),
    )


# --- KPI ---------------------------------------------------------------------------


async def kpi(session: AsyncSession, date_from: date, date_to: date) -> vm.Kpi:
    start, end = day_range(date_from, date_to)
    local_day = func.date(func.timezone("Europe/Prague", m.Order.created_at)).label("day")
    rows = await session.execute(
        _created_between(
            select(local_day, m.Order.routing_path, func.count()).where(m.Order.routing_path.is_not(None)),
            start,
            end,
        )
        .group_by(local_day, m.Order.routing_path)
        .order_by(local_day)
    )
    days: defaultdict[date, dict[e.RoutingPath, int]] = defaultdict(dict)
    totals = dict.fromkeys(e.RoutingPath, 0)
    for day, path, count in rows:
        days[day][path] = count
        totals[path] += count
    total = sum(totals.values())

    def percent(path: e.RoutingPath) -> float:
        return round(100 * totals[path] / total, 1) if total else 0.0

    lead_time = func.extract("epoch", m.Shipment.handed_over_at - m.Order.created_at) / 60
    average, handed_over = (
        await session.execute(
            _created_between(
                select(func.avg(lead_time), func.count())
                .select_from(m.Order)
                .join(m.Shipment, m.Shipment.order_id == m.Order.id)
                .where(m.Shipment.handed_over_at.is_not(None)),
                start,
                end,
            )
        )
    ).one()
    return vm.Kpi(
        total_routed=total,
        stp_percent=percent(e.RoutingPath.STP),
        sms_percent=percent(e.RoutingPath.SMS),
        exception_percent=percent(e.RoutingPath.VYJIMKA),
        average_lead_time_minutes=round(float(average), 1) if average is not None else None,
        handed_over_count=handed_over,
        daily=[
            vm.KpiDay(
                date=day,
                stp=counts.get(e.RoutingPath.STP, 0),
                sms=counts.get(e.RoutingPath.SMS, 0),
                exception=counts.get(e.RoutingPath.VYJIMKA, 0),
            )
            for day, counts in days.items()
        ],
    )


# --- Warehouse -----------------------------------------------------------------------


async def picking_order(session: AsyncSession, order_id: uuid.UUID) -> vm.PickingOrder:
    order = await get_order_full(session, order_id)
    waiting = await session.scalar(
        select(func.count()).select_from(m.Order).where(m.Order.status == e.OrderStatus.V_PRIPRAVE)
    )
    return vm.PickingOrder(
        order_id=order.id,
        order_number=order.order_number,
        created_at=order.created_at,
        is_limited_drop=order.is_limited_drop,
        items=[
            vm.PickingItem(
                id=item.id,
                sku=item.product.sku,
                ean=item.product.ean,
                name=item.product.name,
                location=item.product.location,
                quantity=item.quantity,
                scanned_quantity=item.scanned_quantity,
            )
            for item in sorted(order.items, key=lambda item: item.product.location)
        ],
        waiting_count=waiting or 0,
    )


async def next_picking_order(session: AsyncSession, after: uuid.UUID | None) -> vm.PickingOrder | None:
    """The oldest waiting order, or the one following `after`, wrapping round to the oldest."""
    queue = list(
        await session.scalars(
            select(m.Order.id)
            .where(m.Order.status == e.OrderStatus.V_PRIPRAVE)
            .order_by(m.Order.created_at, m.Order.id)
        )
    )
    if not queue:
        return None
    index = (queue.index(after) + 1) % len(queue) if after in queue else 0
    return await picking_order(session, queue[index])


async def packing_order(session: AsyncSession, order_id: uuid.UUID) -> vm.PackingOrder:
    order = await get_order_full(session, order_id)
    shipment = await session.scalar(select(m.Shipment).where(m.Shipment.order_id == order_id))
    if shipment is None or order.status not in (e.OrderStatus.VYCHYSTANO, e.OrderStatus.PRIPRAVENA):
        raise ConflictError(f"Order {order.order_number} cannot be packed in state {order.status}")
    failed = await session.scalar(
        select(func.count())
        .select_from(m.ScheduledJob)
        .where(
            m.ScheduledJob.order_id == order_id,
            m.ScheduledJob.job_type == e.JobType.PRINT_LABEL,
            m.ScheduledJob.status == e.JobStatus.FAILED,
        )
    )
    return vm.PackingOrder(
        order_id=order.id,
        order_number=order.order_number,
        order_status=order.status,
        carrier_code=order.carrier_code,
        expected_weight_g=expected_weight(order.items),
        packaging_type=shipment.packaging_type,
        weight_g=shipment.weight_g,
        tracking_number=shipment.tracking_number,
        label_state=vm.label_state(shipment, bool(failed)),
        items=[
            vm.PackingItem(sku=item.product.sku, name=item.product.name, quantity=item.quantity)
            for item in order.items
        ],
    )


async def find_order_id(session: AsyncSession, order_number: str) -> uuid.UUID:
    order_id = await session.scalar(select(m.Order.id).where(m.Order.order_number == order_number.strip()))
    if order_id is None:
        raise NotFoundError("Order not found")
    return order_id


async def parcel(session: AsyncSession, shipment: m.Shipment) -> vm.Parcel:
    number = await session.scalar(select(m.Order.order_number).where(m.Order.id == shipment.order_id))
    return vm.Parcel(
        order_id=shipment.order_id,
        order_number=number or "",
        tracking_number=shipment.tracking_number or "",
        carrier_code=shipment.carrier_code,
        weight_g=shipment.weight_g,
        cod_amount=shipment.cod_amount,
    )


async def ready_parcels(session: AsyncSession, carrier: e.CarrierCode) -> list[vm.Parcel]:
    rows = await session.execute(
        select(m.Shipment, m.Order.order_number)
        .join(m.Order, m.Order.id == m.Shipment.order_id)
        .where(m.Shipment.carrier_code == carrier, m.Shipment.status == e.ShipmentStatus.PRIPRAVENA)
        .order_by(m.Order.order_number)
    )
    return [
        vm.Parcel(
            order_id=shipment.order_id,
            order_number=number,
            tracking_number=shipment.tracking_number or "",
            carrier_code=shipment.carrier_code,
            weight_g=shipment.weight_g,
            cod_amount=shipment.cod_amount,
        )
        for shipment, number in rows
    ]


async def handover_protocol(session: AsyncSession, protocol_id: uuid.UUID) -> bytes:
    rows = (
        await session.execute(
            select(m.Shipment, m.Order.order_number)
            .join(m.Order, m.Order.id == m.Shipment.order_id)
            .where(m.Shipment.handover_protocol_id == protocol_id)
            .order_by(m.Order.order_number)
        )
    ).all()
    if not rows:
        raise NotFoundError("Protocol not found")
    first = rows[0][0]
    return render_protocol(
        protocol_id,
        first.carrier_code.value,
        format_datetime(first.handed_over_at) if first.handed_over_at else "",
        [ProtocolRow(number, s.tracking_number or "", s.weight_g, s.cod_amount) for s, number in rows],
    )


def _return_order(order: m.Order, tracking_number: str | None) -> vm.ReturnOrder:
    return vm.ReturnOrder(
        order_id=order.id,
        order_number=order.order_number,
        tracking_number=tracking_number,
        order_status=order.status,
        payment_method=order.payment_method,
        needs_manual_intake=order.status is e.OrderStatus.PREDANA_DOPRAVCI,
        items=[
            vm.ReturnItem(
                id=item.id,
                sku=item.product.sku,
                ean=item.product.ean,
                name=item.product.name,
                quantity=item.quantity,
            )
            for item in order.items
        ],
    )


async def return_order(session: AsyncSession, order_id: uuid.UUID) -> vm.ReturnOrder:
    order = await get_order_full(session, order_id)
    if order.status not in (e.OrderStatus.VRACENA, e.OrderStatus.PREDANA_DOPRAVCI):
        raise ConflictError(f"Order {order.order_number} in state {order.status} is not a return")
    tracking = await session.scalar(select(m.Shipment.tracking_number).where(m.Shipment.order_id == order_id))
    return _return_order(order, tracking)


async def list_returns(session: AsyncSession) -> list[vm.ReturnOrder]:
    rows = await session.execute(
        select(m.Order, m.Shipment.tracking_number)
        .join(m.Shipment, m.Shipment.order_id == m.Order.id)
        .where(m.Order.status == e.OrderStatus.VRACENA)
        .options(selectinload(m.Order.items).joinedload(m.OrderItem.product))
        .order_by(m.Order.updated_at)
    )
    return [_return_order(order, tracking) for order, tracking in rows]


# --- Administration --------------------------------------------------------------------


async def admin_config(session: AsyncSession) -> vm.ConfigOut:
    rules = await session.scalars(
        select(m.RiskRule).order_by(m.RiskRule.code).execution_options(populate_existing=True)
    )
    settings = list(await session.scalars(select(m.SystemSetting).execution_options(populate_existing=True)))
    return vm.ConfigOut(
        rules_version=max(row.rules_version for row in settings),
        rules=[vm.RuleOut.model_validate(rule) for rule in rules],
        settings=vm.SettingsIn.model_validate({row.key: row.value for row in settings}),
    )


async def list_audit(
    session: AsyncSession, paging: Paging, entity_name: str | None, search: str | None
) -> vm.Page[vm.AuditRow]:
    statement = select(m.AuditLog)
    if entity_name:
        statement = statement.where(m.AuditLog.entity_name == entity_name)
    order = m.AuditLog.occurred_at.desc()
    if search and (term := search.strip()):
        order_id = await session.scalar(select(m.Order.id).where(m.Order.order_number == term))
        statement = statement.where(m.AuditLog.entity_id == (str(order_id) if order_id else term))
        order = m.AuditLog.occurred_at.asc()
    total = await _count(session, statement)
    rows = await session.scalars(
        statement.options(joinedload(m.AuditLog.actor))
        .order_by(order)
        .offset(paging.offset)
        .limit(paging.page_size)
    )
    return vm.Page(
        items=[vm.AuditRow.from_log(row) for row in rows],
        total=total,
        page=paging.page,
        page_size=paging.page_size,
    )
