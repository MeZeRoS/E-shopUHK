"""Warehouse terminal endpoints (role SKLADNIK)."""

import uuid

from fastapi import APIRouter, Response

from app.api.auth import WarehouseSession
from app.api.dependencies import Context
from app.api.office import pdf_response
from app.clock import utcnow
from app.domain.enums import CarrierCode
from app.presenters import view_models as vm
from app.services import queries
from app.services.warehouse import Inspection

router = APIRouter(prefix="/api/warehouse")


# --- Picking (UC-02) ------------------------------------------------------------------


@router.get("/picking/next", response_model=vm.PickingOrder, responses={204: {}})
async def next_order(
    _: WarehouseSession, context: Context, after: uuid.UUID | None = None
) -> vm.PickingOrder | Response:
    async with context.sessions() as session:
        return await queries.next_picking_order(session, after) or Response(status_code=204)


@router.post("/picking/{order_id}/scan")
async def scan_item(
    _: WarehouseSession, context: Context, order_id: uuid.UUID, data: vm.ScanIn
) -> vm.PickingOrder:
    async with context.sessions.begin() as session:
        await context.services.picking.scan(session, order_id, data.ean)
        await session.flush()
        return await queries.picking_order(session, order_id)


@router.post("/picking/{order_id}/complete", status_code=204)
async def complete_picking(current: WarehouseSession, context: Context, order_id: uuid.UUID) -> None:
    async with context.sessions.begin() as session:
        await context.services.picking.complete(session, order_id, current.actor)


@router.post("/picking/{order_id}/missing", status_code=204)
async def report_missing(
    current: WarehouseSession, context: Context, order_id: uuid.UUID, data: vm.MissingIn
) -> None:
    async with context.sessions.begin() as session:
        await context.services.picking.report_missing(
            session, order_id, data.item_id, current.actor, utcnow()
        )


# --- Packing (UC-03) --------------------------------------------------------------------


@router.get("/packing/{order_number}")
async def get_packing(_: WarehouseSession, context: Context, order_number: str) -> vm.PackingOrder:
    async with context.sessions() as session:
        return await queries.packing_order(session, await queries.find_order_id(session, order_number))


@router.post("/packing/{order_id}")
async def pack(
    current: WarehouseSession, context: Context, order_id: uuid.UUID, data: vm.PackIn
) -> vm.PackingOrder:
    async with context.sessions.begin() as session:
        await context.services.packing.pack(
            session,
            order_id,
            data.packaging_type,
            data.weight_g,
            data.confirm_deviation,
            current.actor,
            utcnow(),
        )
        await session.flush()
        return await queries.packing_order(session, order_id)


@router.post("/packing/{order_id}/reprint")
async def reprint(current: WarehouseSession, context: Context, order_id: uuid.UUID) -> vm.PackingOrder:
    async with context.sessions.begin() as session:
        await context.services.packing.reprint(session, order_id, current.actor, utcnow())
        await session.flush()
        return await queries.packing_order(session, order_id)


# --- Carrier handover (UC-04) ---------------------------------------------------------------


@router.get("/handover/protocols/{protocol_id}.pdf")
async def get_protocol(_: WarehouseSession, context: Context, protocol_id: uuid.UUID) -> Response:
    async with context.sessions() as session:
        data = await queries.handover_protocol(session, protocol_id)
    return pdf_response(data, f"predavaci-protokol-{protocol_id}.pdf")


@router.get("/handover/{carrier}")
async def list_parcels(_: WarehouseSession, context: Context, carrier: CarrierCode) -> list[vm.Parcel]:
    async with context.sessions() as session:
        return await queries.ready_parcels(session, carrier)


@router.post("/handover/{carrier}/scan")
async def scan_parcel(
    _: WarehouseSession, context: Context, carrier: CarrierCode, data: vm.ParcelScanIn
) -> vm.Parcel:
    async with context.sessions() as session:
        shipment = await context.services.handover.check_parcel(session, carrier, data.tracking_number)
        return await queries.parcel(session, shipment)


@router.post("/handover/{carrier}/confirm")
async def confirm_handover(
    current: WarehouseSession, context: Context, carrier: CarrierCode, data: vm.HandoverIn
) -> vm.HandoverOut:
    async with context.sessions.begin() as session:
        protocol_id = await context.services.handover.confirm(
            session, carrier, data.tracking_numbers, current.actor, utcnow()
        )
    return vm.HandoverOut(protocol_id=protocol_id, count=len(set(data.tracking_numbers)))


# --- Returns (UC-05) ----------------------------------------------------------------------------


@router.get("/returns")
async def list_returns(_: WarehouseSession, context: Context) -> list[vm.ReturnOrder]:
    async with context.sessions() as session:
        return await queries.list_returns(session)


@router.post("/returns/scan")
async def scan_return(_: WarehouseSession, context: Context, data: vm.ReturnScanIn) -> vm.ReturnOrder:
    async with context.sessions() as session:
        return await queries.return_order(session, await context.services.returns.find(session, data.code))


@router.post("/returns/{order_id}/manual-intake")
async def manual_intake(current: WarehouseSession, context: Context, order_id: uuid.UUID) -> vm.ReturnOrder:
    async with context.sessions.begin() as session:
        await context.services.returns.manual_intake(session, order_id, current.actor)
        await session.flush()
        return await queries.return_order(session, order_id)


@router.post("/returns/{order_id}/inspect", status_code=204)
async def inspect_return(
    current: WarehouseSession, context: Context, order_id: uuid.UUID, data: vm.InspectionIn
) -> None:
    results = {item.item_id: Inspection(item.undamaged, item.damaged) for item in data.items}
    async with context.sessions.begin() as session:
        await context.services.returns.inspect(session, order_id, results, current.actor)
