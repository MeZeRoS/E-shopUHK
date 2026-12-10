"""Order Manager and administrator endpoints."""

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from app.api.auth import AdminSession, ManagerSession, OfficeSession
from app.api.dependencies import Context
from app.clock import utcnow
from app.domain.enums import OrderStatus, PaymentMethod
from app.presenters import view_models as vm
from app.services import queries
from app.services.queries import Paging

router = APIRouter(prefix="/api")


def paging(
    page: Annotated[int, Query(ge=1, le=100_000)] = 1,
    page_size: Annotated[int, Query(alias="pageSize", ge=1, le=100)] = 50,
) -> Paging:
    return Paging(page, page_size)


PagingQuery = Annotated[Paging, Depends(paging)]
DateFrom = Annotated[date | None, Query(alias="dateFrom")]
DateTo = Annotated[date | None, Query(alias="dateTo")]
Search = Annotated[str | None, Query(max_length=128)]


def pdf_response(data: bytes, filename: str) -> Response:
    headers = {"Content-Disposition": f'inline; filename="{filename}"'}
    return Response(data, media_type="application/pdf", headers=headers)


# --- Exceptions ---------------------------------------------------------------------


@router.get("/exceptions")
async def list_exceptions(_: OfficeSession, context: Context, page: PagingQuery) -> vm.Page[vm.ExceptionRow]:
    async with context.sessions() as session:
        return await queries.list_exceptions(session, page, utcnow())


@router.get("/exceptions/{exception_id}")
async def get_exception(_: OfficeSession, context: Context, exception_id: uuid.UUID) -> vm.ExceptionDetail:
    async with context.sessions() as session:
        return await queries.exception_detail(session, exception_id, utcnow())


@router.post("/exceptions/{exception_id}/claim")
async def claim(
    current: ManagerSession, context: Context, exception_id: uuid.UUID, data: vm.ClaimIn
) -> vm.ExceptionDetail:
    async with context.sessions.begin() as session:
        await context.services.exceptions.claim(session, exception_id, data.version, current.user)
        await session.flush()
        return await queries.exception_detail(session, exception_id, utcnow())


@router.post("/exceptions/{exception_id}/release")
async def release(current: ManagerSession, context: Context, exception_id: uuid.UUID) -> vm.ExceptionDetail:
    async with context.sessions.begin() as session:
        await context.services.exceptions.release(session, exception_id, current.user)
        await session.flush()
        return await queries.exception_detail(session, exception_id, utcnow())


@router.post("/exceptions/{exception_id}/contacts")
async def add_contact(
    current: ManagerSession, context: Context, exception_id: uuid.UUID, data: vm.ContactIn
) -> vm.ExceptionDetail:
    async with context.sessions.begin() as session:
        await context.services.exceptions.add_contact(
            session, exception_id, current.user, data.channel, data.outcome, data.note, utcnow()
        )
        await session.flush()
        return await queries.exception_detail(session, exception_id, utcnow())


@router.post("/exceptions/{exception_id}/approve")
async def approve(current: ManagerSession, context: Context, exception_id: uuid.UUID) -> vm.ExceptionDetail:
    async with context.sessions.begin() as session:
        await context.services.exceptions.approve(session, exception_id, current.user, utcnow())
        await session.flush()
        return await queries.exception_detail(session, exception_id, utcnow())


@router.post("/exceptions/{exception_id}/reject")
async def reject(
    current: ManagerSession, context: Context, exception_id: uuid.UUID, data: vm.RejectIn
) -> vm.ExceptionDetail:
    async with context.sessions.begin() as session:
        await context.services.exceptions.reject(session, exception_id, current.user, data.reason, utcnow())
        await session.flush()
        return await queries.exception_detail(session, exception_id, utcnow())


# --- Orders and KPI --------------------------------------------------------------------


@router.get("/orders")
async def list_orders(
    _: OfficeSession,
    context: Context,
    page: PagingQuery,
    status: OrderStatus | None = None,
    payment_method: Annotated[PaymentMethod | None, Query(alias="paymentMethod")] = None,
    date_from: DateFrom = None,
    date_to: DateTo = None,
    search: Search = None,
) -> vm.Page[vm.OrderRow]:
    async with context.sessions() as session:
        return await queries.list_orders(session, page, status, payment_method, date_from, date_to, search)


@router.get("/orders/{order_id}")
async def get_order(_: OfficeSession, context: Context, order_id: uuid.UUID) -> vm.OrderDetail:
    async with context.sessions() as session:
        return await queries.order_detail(session, order_id)


@router.get("/orders/{order_id}/invoice.pdf")
async def get_invoice(_: OfficeSession, context: Context, order_id: uuid.UUID) -> Response:
    async with context.sessions() as session:
        number, data = await queries.invoice_pdf(session, order_id)
    return pdf_response(data, f"{number}.pdf")


@router.get("/kpi")
async def get_kpi(
    _: OfficeSession,
    context: Context,
    date_from: Annotated[date, Query(alias="dateFrom")],
    date_to: Annotated[date, Query(alias="dateTo")],
) -> vm.Kpi:
    async with context.sessions() as session:
        return await queries.kpi(session, date_from, date_to)


# --- Administration ----------------------------------------------------------------------


@router.get("/admin/config")
async def get_config(_: AdminSession, context: Context) -> vm.ConfigOut:
    async with context.sessions() as session:
        return await queries.admin_config(session)


@router.put("/admin/config/rules/{code}")
async def update_rule(current: AdminSession, context: Context, code: str, data: vm.RuleIn) -> vm.ConfigOut:
    async with context.sessions.begin() as session:
        await context.services.admin.update_rule(
            session, code, data.points, data.is_active, data.parameter, current.actor
        )
        await session.flush()
        return await queries.admin_config(session)


@router.put("/admin/config/settings")
async def update_settings(current: AdminSession, context: Context, data: vm.SettingsUpdateIn) -> vm.ConfigOut:
    async with context.sessions.begin() as session:
        values = data.model_dump(exclude={"rules_version"})
        await context.services.admin.update_settings(session, data.rules_version, values, current.actor)
        await session.flush()
        return await queries.admin_config(session)


@router.get("/admin/audit")
async def list_audit(
    _: AdminSession,
    context: Context,
    page: PagingQuery,
    entity_name: Annotated[str | None, Query(alias="entityName", max_length=64)] = None,
    search: Search = None,
) -> vm.Page[vm.AuditRow]:
    async with context.sessions() as session:
        return await queries.list_audit(session, page, entity_name, search)
