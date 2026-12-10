"""Populate `orderhub_dev` with comprehensive scenarios for live defense demos.

Run from `backend/`:
    uv run python -m scripts.seed_defense_scenarios --reset
"""

import argparse
import asyncio
import shutil
import uuid
from datetime import datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select, text, update

from app.adapters.local import create_local_ports
from app.clock import PRAGUE, utcnow
from app.config import Settings, get_settings
from app.container import Services, build_services
from app.db.models import Base, Order, OrderException, OrderItem, Product, ScheduledJob, Shipment, User
from app.db.repositories.audit import SYSTEM, Actor
from app.db.repositories.orders import lock_order
from app.db.repositories.runtime_config import DEFAULT_SETTINGS
from app.db.session import SessionFactory, create_engine, create_session_factory
from app.domain.enums import (
    CarrierCode,
    ExceptionType,
    JobStatus,
    JobType,
    PackagingType,
    PaymentMethod,
    TemplateCode,
)
from app.services.lifecycle import open_exception
from app.services.notifications import alert_admins
from app.services.order_intake import NewOrder, NewOrderItem
from app.services.warehouse import Inspection, expected_weight
from app.worker import Worker
from scripts.seed_dev_data import seed_catalogue, seed_configuration, seed_users

PRAGUE_ADDR = {
    "street": "Václavské náměstí 12",
    "city": "Praha",
    "postal_code": "11000",
    "country": "CZ",
}
BRNO_ADDR = {
    "street": "Masarykova 31",
    "city": "Brno",
    "postal_code": "60200",
    "country": "CZ",
}
HK_ADDR = {
    "street": "Velké náměstí 24",
    "city": "Hradec Králové",
    "postal_code": "50003",
    "country": "CZ",
}
PLZEN_ADDR = {
    "street": "Náměstí Republiky 8",
    "city": "Plzeň",
    "postal_code": "30100",
    "country": "CZ",
}
OSTRAVA_ADDR = {
    "street": "Stodolní 14",
    "city": "Ostrava",
    "postal_code": "70200",
    "country": "CZ",
}


def make_order_input(
    *,
    tag: str,
    email: str,
    first_name: str,
    last_name: str,
    items: list[tuple[str, int, str]],
    payment_method: PaymentMethod = PaymentMethod.DOBIRKA,
    carrier_code: CarrierCode = CarrierCode.PPL,
    phone: str = "+420777123456",
    shipping: dict[str, str] | None = None,
    billing: dict[str, str] | None = None,
    is_limited_drop: bool = False,
) -> NewOrder:
    ship = shipping or PRAGUE_ADDR
    bill = billing or ship
    return NewOrder(
        eshop_order_id=f"DEFENSE-{tag}-{uuid.uuid4().hex[:8]}",
        payment_method=payment_method,
        carrier_code=carrier_code,
        is_limited_drop=is_limited_drop,
        email=email,
        phone=phone,
        first_name=first_name,
        last_name=last_name,
        shipping_address=ship,
        billing_address=bill,
        items=tuple(NewOrderItem(sku, qty, Decimal(price)) for sku, qty, price in items),
    )


async def create_order(
    sessions: SessionFactory,
    services: Services,
    data: NewOrder,
    at: datetime,
) -> Order:
    async with sessions.begin() as session:
        order, _ = await services.intake.create(session, data, at)
        return order


async def pay_order(
    sessions: SessionFactory,
    services: Services,
    order: Order,
    amount: Decimal,
    at: datetime,
) -> None:
    async with sessions.begin() as session:
        await services.payments.receive(session, f"PAY-{uuid.uuid4().hex[:10]}", order.id, amount, at)


async def pick_order(
    sessions: SessionFactory,
    services: Services,
    order_id: uuid.UUID,
    actor: Actor,
) -> None:
    async with sessions.begin() as session:
        rows = list(
            await session.execute(
                select(OrderItem.quantity, Product.ean)
                .join(Product, Product.id == OrderItem.product_id)
                .where(OrderItem.order_id == order_id)
            )
        )
        for qty, ean in rows:
            for _ in range(qty):
                await services.picking.scan(session, order_id, ean)
        await services.picking.complete(session, order_id, actor)


async def pack_order(
    sessions: SessionFactory,
    services: Services,
    order_id: uuid.UUID,
    actor: Actor,
    at: datetime,
    packaging: PackagingType = PackagingType.BOX_M,
) -> None:
    async with sessions.begin() as session:
        items = list(await session.scalars(select(OrderItem).where(OrderItem.order_id == order_id)))
        for item in items:
            await session.refresh(item, ["product"])
        weight = expected_weight(items)
        await services.packing.pack(session, order_id, packaging, weight, False, actor, at)


async def handover_order(
    sessions: SessionFactory,
    services: Services,
    order_id: uuid.UUID,
    actor: Actor,
    at: datetime,
) -> str:
    async with sessions.begin() as session:
        shipment = (await session.scalars(select(Shipment).where(Shipment.order_id == order_id))).one()
        assert shipment.tracking_number is not None
        await services.handover.confirm(session, shipment.carrier_code, [shipment.tracking_number], actor, at)
        return shipment.tracking_number


async def deliver_order(
    sessions: SessionFactory,
    services: Services,
    tracking_number: str,
    at: datetime,
    collected: Decimal | None = None,
) -> None:
    async with sessions.begin() as session:
        await services.carrier_events.delivered(
            session, f"DEL-{uuid.uuid4().hex[:10]}", tracking_number, at, collected, at
        )


async def return_order(
    sessions: SessionFactory,
    services: Services,
    tracking_number: str,
) -> None:
    async with sessions.begin() as session:
        await services.carrier_events.returned(session, f"RET-{uuid.uuid4().hex[:10]}", tracking_number)


async def decrypt_cod_token(sessions: SessionFactory, services: Services, order_id: uuid.UUID) -> str:
    async with sessions() as session:
        payloads = list(
            await session.scalars(
                select(ScheduledJob.payload).where(
                    ScheduledJob.order_id == order_id,
                    ScheduledJob.job_type == JobType.SEND_NOTIFICATION,
                    ScheduledJob.status == JobStatus.PENDING,
                )
            )
        )
        for payload in payloads:
            if "token_enc" in payload:
                return services.cod.decrypt(str(payload["token_enc"]))
    raise RuntimeError(f"COD token not found for order {order_id}")


async def complete_through_delivery(
    sessions: SessionFactory,
    services: Services,
    worker: Worker,
    order: Order,
    *,
    sklad_actor: Actor,
    start_at: datetime,
    lead_minutes: int,
) -> None:
    await worker.run_due_jobs(start_at + timedelta(minutes=2))
    await pick_order(sessions, services, order.id, sklad_actor)
    await pack_order(sessions, services, order.id, sklad_actor, start_at + timedelta(minutes=12))
    await worker.run_due_jobs(start_at + timedelta(minutes=13))
    tracking = await handover_order(
        sessions, services, order.id, sklad_actor, start_at + timedelta(minutes=lead_minutes)
    )
    await deliver_order(sessions, services, tracking, start_at + timedelta(hours=18))
    await worker.run_due_jobs(start_at + timedelta(hours=18, minutes=1))


async def load_users(sessions: SessionFactory) -> dict[str, User]:
    async with sessions() as session:
        users = list(await session.scalars(select(User)))
        return {u.email: u for u in users}


async def load_picking_summary(sessions: SessionFactory, order_id: uuid.UUID) -> str:
    async with sessions() as session:
        rows = list(
            await session.execute(
                select(Product.location, Product.ean, OrderItem.quantity, Product.name, Product.weight_g)
                .join(OrderItem, OrderItem.product_id == Product.id)
                .where(OrderItem.order_id == order_id)
                .order_by(Product.location)
            )
        )
        weight = sum(qty * w for _, _, qty, _, w in rows)
        parts = [f"{loc} | EAN {ean} | {qty}x {name}" for loc, ean, qty, name, _ in rows]
        return f"{'; '.join(parts)} (celkem {weight} g)"


async def fail_carrier_booking(
    sessions: SessionFactory, order_id: uuid.UUID, at: datetime, *, open_exc: bool
) -> None:
    async with sessions.begin() as session:
        await session.execute(
            update(ScheduledJob)
            .where(ScheduledJob.order_id == order_id, ScheduledJob.job_type == JobType.BOOK_CARRIER)
            .values(
                status=JobStatus.FAILED,
                attempts=3,
                last_error="IntegrationError: Carrier API HTTP 503 Service Unavailable",
                updated_at=at,
            )
        )
        if open_exc:
            await lock_order(session, order_id)
            await open_exception(session, order_id, ExceptionType.INTEGRACE, at, SYSTEM)
            await alert_admins(
                session,
                order_id,
                TemplateCode.INTEGRATION_ALERT,
                JobType.BOOK_CARRIER.value,
                f"seed-int:{order_id}",
                at,
            )


async def seed_all(settings: Settings, *, reset: bool) -> None:
    engine = create_engine(settings.database_url)
    sessions = create_session_factory(engine)
    try:
        if reset:
            # Keep api-port.txt: scripts/start.ps1 wrote it for the API that is running now.
            for entry in settings.var_dir.glob("*"):
                if entry.is_dir():
                    shutil.rmtree(entry, ignore_errors=True)
                elif entry.name != "api-port.txt":
                    entry.unlink()
            async with sessions.begin() as session:
                tables = ", ".join(table.name for table in Base.metadata.sorted_tables)
                await session.execute(text(f"TRUNCATE {tables} CASCADE"))
                await seed_configuration(session)
                await seed_catalogue(session)
                await seed_users(session)
        else:
            async with sessions() as session:
                existing = await session.scalar(select(func.count()).select_from(Order))
                if existing and existing > 0:
                    print(
                        f"orderhub_dev already has {existing} orders. "
                        "Re-run with --reset to rebuild clean defense scenarios."
                    )
                    return
            async with sessions.begin() as session:
                await seed_configuration(session)
                await seed_catalogue(session)
                await seed_users(session)

        ports = create_local_ports(settings.var_dir)
        services = build_services(settings, ports)
        worker = Worker(sessions, services)
        users = await load_users(sessions)

        admin_user = users["admin@orderhub.example"]
        om1_user = users["manager@orderhub.example"]
        om2_user = users["manager2@orderhub.example"]
        sklad_user = users["sklad@orderhub.example"]
        sklad_actor = Actor.user(sklad_user.id)
        admin_actor = Actor.user(admin_user.id)

        now = utcnow()
        day4 = now - timedelta(days=4)
        day3 = now - timedelta(days=3)
        day2 = now - timedelta(days=2)
        day1 = now - timedelta(days=1)

        # 1. Admin live config update (adds blacklist entries and USER audit entry)
        async with sessions.begin() as session:
            updated_settings = {
                **DEFAULT_SETTINGS,
                "blacklist": {"emails": ["podvodnik@example.cz"], "phones": ["+420600999999"]},
            }
            await services.admin.update_settings(session, 1, updated_settings, admin_actor)

        # 2. Historical Completed Orders (DORUCENA) across days -4..-1
        # Loyal returning customer (karel.dvorak@example.cz) - 2 completed orders
        for idx, when in enumerate((day4, day3), start=1):
            o = await create_order(
                sessions,
                services,
                make_order_input(
                    tag=f"loyal-{idx}",
                    email="karel.dvorak@example.cz",
                    first_name="Karel",
                    last_name="Dvořák",
                    items=[("MERCH-TEE-WHT-L", 1, "590.00"), ("MERCH-MUG-LOGO", 1, "249.00")],
                    payment_method=PaymentMethod.ONLINE,
                    carrier_code=CarrierCode.PPL,
                ),
                when,
            )
            await pay_order(sessions, services, o, Decimal("839.00"), when + timedelta(minutes=3))
            await complete_through_delivery(
                sessions, services, worker, o, sklad_actor=sklad_actor, start_at=when, lead_minutes=52
            )

        # Problematic returning customer (tomas.kral@example.cz) - 2 completed orders first
        for idx, when in enumerate((day4 + timedelta(hours=2), day3 + timedelta(hours=2)), start=1):
            o = await create_order(
                sessions,
                services,
                make_order_input(
                    tag=f"kral-ok-{idx}",
                    email="tomas.kral@example.cz",
                    first_name="Tomáš",
                    last_name="Král",
                    items=[("MERCH-TEE-BLK-M", 1, "590.00")],
                    payment_method=PaymentMethod.ONLINE,
                    carrier_code=CarrierCode.ZASILKOVNA,
                    shipping=BRNO_ADDR,
                ),
                when,
            )
            await pay_order(sessions, services, o, Decimal("590.00"), when + timedelta(minutes=2))
            await complete_through_delivery(
                sessions, services, worker, o, sklad_actor=sklad_actor, start_at=when, lead_minutes=48
            )

        # More STP completed orders across days -3..-1
        stp_specs: list[tuple[datetime, str, str, str, PaymentMethod, CarrierCode, int]] = [
            (
                day3 + timedelta(hours=4),
                "petra.svobodova@example.cz",
                "Petra",
                "Svobodová",
                PaymentMethod.DOBIRKA,
                CarrierCode.PPL,
                61,
            ),
            (
                day2,
                "lukas.prochazka@example.cz",
                "Lukáš",
                "Procházka",
                PaymentMethod.ONLINE,
                CarrierCode.DPD,
                44,
            ),
            (
                day2 + timedelta(hours=3),
                "jana.vesela@example.cz",
                "Jana",
                "Veselá",
                PaymentMethod.DOBIRKA,
                CarrierCode.ZASILKOVNA,
                67,
            ),
            (
                day1,
                "martin.cerny@example.cz",
                "Martin",
                "Černý",
                PaymentMethod.ONLINE,
                CarrierCode.PPL,
                55,
            ),
            (
                day1 + timedelta(hours=2),
                "hana.benesova@example.cz",
                "Hana",
                "Benešová",
                PaymentMethod.DOBIRKA,
                CarrierCode.DPD,
                72,
            ),
            (
                day1 + timedelta(hours=4),
                "ondrej.fiala@example.cz",
                "Ondřej",
                "Fiala",
                PaymentMethod.ONLINE,
                CarrierCode.PPL,
                49,
            ),
        ]
        delivered_sample_number = ""
        for idx, (when, email, fn, ln, method, carrier, lead_min) in enumerate(stp_specs, start=1):
            o = await create_order(
                sessions,
                services,
                make_order_input(
                    tag=f"stp-{idx}",
                    email=email,
                    first_name=fn,
                    last_name=ln,
                    items=[("MERCH-HOODIE-BLK-L", 1, "1290.00"), ("MERCH-CAP-BLK", 1, "390.00")],
                    payment_method=method,
                    carrier_code=carrier,
                    shipping=HK_ADDR if idx % 2 else PLZEN_ADDR,
                ),
                when,
            )
            if method is PaymentMethod.ONLINE:
                await pay_order(sessions, services, o, Decimal("1680.00"), when + timedelta(minutes=4))
            await complete_through_delivery(
                sessions,
                services,
                worker,
                o,
                sklad_actor=sklad_actor,
                start_at=when,
                lead_minutes=lead_min,
            )
            delivered_sample_number = o.order_number

        # Historical SMS-routed completed order (COD 3,200 Kč -> score 45 -> confirmed -> delivered)
        sms_done = await create_order(
            sessions,
            services,
            make_order_input(
                tag="sms-done",
                email="klara.markova@example.cz",
                first_name="Klára",
                last_name="Marková",
                items=[("MERCH-HOODIE-GRY-M", 2, "1600.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.PPL,
            ),
            day2 + timedelta(hours=5),
        )
        token_done = await decrypt_cod_token(sessions, services, sms_done.id)
        await worker.run_due_jobs(day2 + timedelta(hours=5, minutes=1))
        async with sessions.begin() as session:
            await services.cod.confirm(session, token_done, day2 + timedelta(hours=5, minutes=10))
        await complete_through_delivery(
            sessions,
            services,
            worker,
            sms_done,
            sklad_actor=sklad_actor,
            start_at=day2 + timedelta(hours=5, minutes=10),
            lead_minutes=74,
        )

        # Historical VYJIMKA-routed completed order (OM approved -> delivered)
        exc_done = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-done",
                email="radek.pokorny@tempmail.com",
                first_name="Radek",
                last_name="Pokorný",
                items=[("MERCH-HOODIE-BLK-XL", 4, "1290.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.PPL,
                shipping=PRAGUE_ADDR,
                billing=BRNO_ADDR,
            ),
            day2 + timedelta(hours=6),
        )
        async with sessions.begin() as session:
            stmt = select(OrderException).where(OrderException.order_id == exc_done.id)
            ex = (await session.scalars(stmt)).one()
            await services.exceptions.claim(session, ex.id, ex.version, om1_user)
            await services.exceptions.add_contact(
                session,
                ex.id,
                om1_user,
                "PHONE",
                "REACHED",
                "Zákazník potvrdil adresu na pobočce",
                day2 + timedelta(hours=6, minutes=15),
            )
            await services.exceptions.approve(session, ex.id, om1_user, day2 + timedelta(hours=6, minutes=20))
        await complete_through_delivery(
            sessions,
            services,
            worker,
            exc_done,
            sklad_actor=sklad_actor,
            start_at=day2 + timedelta(hours=6, minutes=20),
            lead_minutes=80,
        )

        # 3. Historical Processed Returns (NEDORUCENA, 3 orders)
        # 2 COD returns for tomas.kral@example.cz (raises unclaimed_cod_12m_count -> 2!)
        kral_returns = ((day2 + timedelta(hours=7), False), (day1 + timedelta(hours=5), True))
        for idx, (when, has_damage) in enumerate(kral_returns, start=1):
            o = await create_order(
                sessions,
                services,
                make_order_input(
                    tag=f"kral-ret-{idx}",
                    email="tomas.kral@example.cz",
                    first_name="Tomáš",
                    last_name="Král",
                    items=[("MERCH-TEE-WHT-M", 2, "590.00")],
                    payment_method=PaymentMethod.DOBIRKA,
                    carrier_code=CarrierCode.PPL,
                    shipping=BRNO_ADDR,
                ),
                when,
            )
            if idx == 2:
                tok = await decrypt_cod_token(sessions, services, o.id)
                await worker.run_due_jobs(when + timedelta(minutes=1))
                async with sessions.begin() as session:
                    await services.cod.confirm(session, tok, when + timedelta(minutes=2))
            await worker.run_due_jobs(when + timedelta(minutes=3))
            await pick_order(sessions, services, o.id, sklad_actor)
            await pack_order(sessions, services, o.id, sklad_actor, when + timedelta(minutes=10))
            await worker.run_due_jobs(when + timedelta(minutes=11))
            trn = await handover_order(sessions, services, o.id, sklad_actor, when + timedelta(minutes=50))
            await return_order(sessions, services, trn)
            async with sessions.begin() as session:
                oi = (await session.scalars(select(OrderItem).where(OrderItem.order_id == o.id))).one()
                insp = (
                    {oi.id: Inspection(undamaged=1, damaged=1)}
                    if has_damage
                    else {oi.id: Inspection(undamaged=2, damaged=0)}
                )
                await services.returns.inspect(session, o.id, insp, sklad_actor)

        # 1 COD return for eva.horakova@example.cz
        ret_eva = await create_order(
            sessions,
            services,
            make_order_input(
                tag="eva-ret",
                email="eva.horakova@example.cz",
                first_name="Eva",
                last_name="Horáková",
                items=[("MERCH-TOTE-NAT", 2, "290.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.DPD,
                shipping=OSTRAVA_ADDR,
            ),
            day1 + timedelta(hours=6),
        )
        await worker.run_due_jobs(day1 + timedelta(hours=6, minutes=2))
        await pick_order(sessions, services, ret_eva.id, sklad_actor)
        await pack_order(sessions, services, ret_eva.id, sklad_actor, day1 + timedelta(hours=6, minutes=12))
        await worker.run_due_jobs(day1 + timedelta(hours=6, minutes=13))
        trn_eva = await handover_order(sessions, services, ret_eva.id, sklad_actor, day1 + timedelta(hours=7))
        await return_order(sessions, services, trn_eva)
        async with sessions.begin() as session:
            oi = (await session.scalars(select(OrderItem).where(OrderItem.order_id == ret_eva.id))).one()
            await services.returns.inspect(session, ret_eva.id, {oi.id: Inspection(2, 0)}, sklad_actor)

        # 4. Historical Canceled Orders (ZRUSENA — all 4 CancelReason values)
        # 4a. NEDOSTUPNOST
        await create_order(
            sessions,
            services,
            make_order_input(
                tag="cancel-oos",
                email="filip.maly@example.cz",
                first_name="Filip",
                last_name="Malý",
                items=[("MERCH-TEE-WHT-S", 1, "590.00"), ("MERCH-SOCKS-LOGO", 1, "149.00")],
                payment_method=PaymentMethod.ONLINE,
            ),
            day1 + timedelta(hours=7),
        )
        await worker.run_due_jobs(day1 + timedelta(hours=7, minutes=1))

        # 4b. NEZAPLACENO + late payment auto-refund (FR-07)
        canc_unpaid = await create_order(
            sessions,
            services,
            make_order_input(
                tag="cancel-unpaid-refund",
                email="michal.kucera@example.cz",
                first_name="Michal",
                last_name="Kučera",
                items=[("MERCH-TEE-BLK-L", 1, "590.00")],
                payment_method=PaymentMethod.ONLINE,
            ),
            day1 + timedelta(hours=8),
        )
        await worker.run_due_jobs(day1 + timedelta(hours=8, minutes=35))
        late_pay_at = day1 + timedelta(hours=8, minutes=50)
        await pay_order(sessions, services, canc_unpaid, Decimal("590.00"), late_pay_at)
        await worker.run_due_jobs(day1 + timedelta(hours=8, minutes=51))

        # 4c. NEPOTVRZENA_DOBIRKA
        await create_order(
            sessions,
            services,
            make_order_input(
                tag="cancel-cod-exp",
                email="simona.navratilova@example.cz",
                first_name="Simona",
                last_name="Navrátilová",
                items=[("MERCH-HOODIE-GRY-L", 2, "1600.00")],
                payment_method=PaymentMethod.DOBIRKA,
            ),
            day1 + timedelta(hours=9),
        )
        await worker.run_due_jobs(day1 + timedelta(hours=11, minutes=5))

        # 4d. ZAMITNUTO_OM (paid ONLINE order rejected by OM -> REFUND_PAYMENT)
        canc_om = await create_order(
            sessions,
            services,
            make_order_input(
                tag="cancel-om-rej",
                email="roman.jelinek@tempmail.com",
                first_name="Roman",
                last_name="Jelínek",
                items=[("MERCH-HOODIE-BLK-M", 4, "1400.00")],
                payment_method=PaymentMethod.ONLINE,
                shipping=PRAGUE_ADDR,
                billing=BRNO_ADDR,
            ),
            day1 + timedelta(hours=10),
        )
        await pay_order(
            sessions, services, canc_om, Decimal("5600.00"), day1 + timedelta(hours=10, minutes=3)
        )
        async with sessions.begin() as session:
            stmt = select(OrderException).where(OrderException.order_id == canc_om.id)
            ex = (await session.scalars(stmt)).one()
            await services.exceptions.claim(session, ex.id, ex.version, om1_user)
            await services.exceptions.reject(
                session,
                ex.id,
                om1_user,
                "Zákazník nepotvrdil objednávku při zpětném hovoru",
                day1 + timedelta(hours=10, minutes=20),
            )
        await worker.run_due_jobs(day1 + timedelta(hours=10, minutes=21))

        # 5. Open Order Manager Exceptions (/exceptions — 7 cases)
        # Exc #1: RIZIKO, OTEVRENA, SLA BREACHED (RED!)
        breach_at = (
            (now - timedelta(days=4)).astimezone(PRAGUE).replace(hour=9, minute=0, second=0, microsecond=0)
        )
        exc_sla = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-sla-breach",
                email="pavel.rizikovy@tempmail.com",
                first_name="Pavel",
                last_name="Rizikový",
                items=[("MERCH-HOODIE-BLK-M", 4, "1290.00")],
                payment_method=PaymentMethod.DOBIRKA,
                shipping=PRAGUE_ADDR,
                billing=BRNO_ADDR,
            ),
            breach_at,
        )
        await worker.run_due_jobs(breach_at + timedelta(hours=6))

        # Exc #2: RIZIKO, OTEVRENA, returning customer history (completed=2, unclaimed=2 -> score 80)
        exc_kral = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-kral",
                email="tomas.kral@example.cz",
                first_name="Tomáš",
                last_name="Král",
                items=[("MERCH-TEE-BLK-XL", 2, "590.00")],
                payment_method=PaymentMethod.DOBIRKA,
                shipping=BRNO_ADDR,
            ),
            now - timedelta(minutes=25),
        )

        # Exc #3: RIZIKO, V_RESENI (claimed by manager2@orderhub.example + contact logged)
        exc_claimed = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-claimed",
                email="david.novotny@mailinator.com",
                first_name="David",
                last_name="Novotný",
                items=[("MERCH-HOODIE-GRY-L", 4, "1490.00")],
                payment_method=PaymentMethod.DOBIRKA,
                shipping=PLZEN_ADDR,
                billing=OSTRAVA_ADDR,
            ),
            now - timedelta(minutes=20),
        )
        async with sessions.begin() as session:
            stmt = select(OrderException).where(OrderException.order_id == exc_claimed.id)
            ex = (await session.scalars(stmt)).one()
            await services.exceptions.claim(session, ex.id, ex.version, om2_user)
            await services.exceptions.add_contact(
                session,
                ex.id,
                om2_user,
                "PHONE",
                "UNREACHABLE",
                "Zákazník nezvedá telefon, zkusit znovu odpoledne",
                now - timedelta(minutes=15),
            )

        # Exc #4: RIZIKO, OTEVRENA, BLACKLISTED (R7 = 100)
        exc_black = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-blacklist",
                email="podvodnik@example.cz",
                first_name="Karel",
                last_name="Blokovaný",
                phone="+420600999999",
                items=[("MERCH-TEE-WHT-M", 1, "590.00")],
                payment_method=PaymentMethod.ONLINE,
            ),
            now - timedelta(minutes=18),
        )
        await pay_order(sessions, services, exc_black, Decimal("590.00"), now - timedelta(minutes=17))

        # Exc #5: PLATBA_NESOULAD, OTEVRENA (1770 Kč order paid 1000 Kč)
        exc_pay = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-mismatch",
                email="tereza.kralova@example.cz",
                first_name="Tereza",
                last_name="Králová",
                items=[("MERCH-TEE-WHT-M", 3, "590.00")],
                payment_method=PaymentMethod.ONLINE,
            ),
            now - timedelta(minutes=16),
        )
        await pay_order(sessions, services, exc_pay, Decimal("1000.00"), now - timedelta(minutes=15))

        # Exc #6: CHYBI_ZBOZI, OTEVRENA (from V_PRIPRAVE)
        exc_missing = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-missing",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-HOODIE-BLK-S", 1, "1290.00"), ("MERCH-CAP-BLK", 1, "390.00")],
                payment_method=PaymentMethod.DOBIRKA,
            ),
            now - timedelta(minutes=14),
        )
        await worker.run_due_jobs(now - timedelta(minutes=13))
        async with sessions.begin() as session:
            oi_stmt = select(OrderItem).where(OrderItem.order_id == exc_missing.id)
            missing_item = (await session.scalars(oi_stmt)).first()
            assert missing_item is not None
            await services.picking.report_missing(
                session, exc_missing.id, missing_item.id, sklad_actor, now - timedelta(minutes=12)
            )

        # Exc #7: INTEGRACE, OTEVRENA (Order stays V_PRIPRAVE, BOOK_CARRIER failed 3x)
        exc_int = await create_order(
            sessions,
            services,
            make_order_input(
                tag="exc-integrace",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-MUG-LOGO", 2, "249.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.DPD,
            ),
            now - timedelta(minutes=10),
        )
        await fail_carrier_booking(sessions, exc_int.id, now - timedelta(minutes=9), open_exc=True)

        # 6. Live Active Waiting Orders (fresh timers at `now`)
        wait_pay_1 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="wait-pay-1",
                email="jakub.marek@example.cz",
                first_name="Jakub",
                last_name="Marek",
                items=[("MERCH-HOODIE-BLK-L", 1, "1290.00"), ("MERCH-TEE-WHT-M", 2, "590.00")],
                payment_method=PaymentMethod.ONLINE,
            ),
            now,
        )
        wait_pay_2 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="wait-pay-2",
                email="veronika.mala@example.cz",
                first_name="Veronika",
                last_name="Malá",
                items=[("MERCH-CAP-BLK", 2, "390.00")],
                payment_method=PaymentMethod.ONLINE,
                carrier_code=CarrierCode.ZASILKOVNA,
            ),
            now,
        )

        # 2 active CEKA_NA_OVERENI_COD orders with live tokens
        cod_1 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="cod-live-1",
                email="veronika.novakova@example.cz",
                first_name="Veronika",
                last_name="Nováková",
                items=[("MERCH-HOODIE-GRY-XL", 2, "1600.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.PPL,
            ),
            now,
        )
        cod_token_1 = await decrypt_cod_token(sessions, services, cod_1.id)

        cod_2 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="cod-live-2",
                email="petr.svoboda@example.cz",
                first_name="Petr",
                last_name="Svoboda",
                items=[("MERCH-TEE-BLK-L", 5, "590.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.ZASILKOVNA,
                shipping=BRNO_ADDR,
            ),
            now,
        )
        cod_token_2 = await decrypt_cod_token(sessions, services, cod_2.id)
        await worker.run_due_jobs(now)

        # 7. Live Warehouse Terminal Scenarios (SKLADNIK)
        # 7a. /warehouse/picking (3 ready V_PRIPRAVE orders)
        pick_1 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="pick-1",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[
                    ("MERCH-MUG-LOGO", 1, "249.00"),
                    ("MERCH-TEE-WHT-L", 2, "590.00"),
                    ("MERCH-HOODIE-BLK-M", 1, "1290.00"),
                ],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.PPL,
            ),
            now - timedelta(minutes=8),
        )
        pick_2 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="pick-2-drop",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("DROP-HOODIE-2026-L", 1, "1990.00"), ("MERCH-CAP-BLK", 1, "390.00")],
                payment_method=PaymentMethod.ONLINE,
                carrier_code=CarrierCode.ZASILKOVNA,
                is_limited_drop=True,
            ),
            now - timedelta(minutes=7),
        )
        await pay_order(sessions, services, pick_2, Decimal("2380.00"), now - timedelta(minutes=6))

        pick_3 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="pick-3",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-TOTE-NAT", 2, "290.00"), ("MERCH-TEE-BLK-S", 1, "590.00")],
                payment_method=PaymentMethod.ONLINE,
                carrier_code=CarrierCode.DPD,
            ),
            now - timedelta(minutes=5),
        )
        await pay_order(sessions, services, pick_3, Decimal("1170.00"), now - timedelta(minutes=4))
        await worker.run_due_jobs(now)

        # 7b. /warehouse/packing (3 VYCHYSTANO orders: 2 with labels, 1 WAITING_FOR_LABEL after pack)
        pack_1 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="pack-1",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-HOODIE-BLK-L", 1, "1290.00"), ("MERCH-TEE-WHT-M", 1, "590.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.PPL,
            ),
            now - timedelta(minutes=11),
        )
        await worker.run_due_jobs(now)
        await pick_order(sessions, services, pack_1.id, sklad_actor)

        pack_2 = await create_order(
            sessions,
            services,
            make_order_input(
                tag="pack-2",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-MUG-LOGO", 2, "249.00")],
                payment_method=PaymentMethod.ONLINE,
                carrier_code=CarrierCode.ZASILKOVNA,
            ),
            now - timedelta(minutes=10),
        )
        await pay_order(sessions, services, pack_2, Decimal("498.00"), now - timedelta(minutes=9))
        await worker.run_due_jobs(now)
        await pick_order(sessions, services, pack_2.id, sklad_actor)

        pack_3_wait_label = await create_order(
            sessions,
            services,
            make_order_input(
                tag="pack-3-wait-label",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-TEE-BLK-M", 1, "590.00")],
                payment_method=PaymentMethod.ONLINE,
                carrier_code=CarrierCode.PPL,
            ),
            now - timedelta(minutes=9),
        )
        await pay_order(sessions, services, pack_3_wait_label, Decimal("590.00"), now - timedelta(minutes=8))
        await fail_carrier_booking(sessions, pack_3_wait_label.id, now - timedelta(minutes=8), open_exc=False)
        await pick_order(sessions, services, pack_3_wait_label.id, sklad_actor)

        # 7c. /warehouse/handover (6 PRIPRAVENA parcels: 3 PPL, 2 ZASILKOVNA, 1 DPD)
        handover_info: list[tuple[str, str, str]] = []
        carriers = (
            CarrierCode.PPL,
            CarrierCode.PPL,
            CarrierCode.PPL,
            CarrierCode.ZASILKOVNA,
            CarrierCode.ZASILKOVNA,
            CarrierCode.DPD,
        )
        for idx, carrier in enumerate(carriers, start=1):
            o = await create_order(
                sessions,
                services,
                make_order_input(
                    tag=f"handover-{idx}",
                    email="karel.dvorak@example.cz",
                    first_name="Karel",
                    last_name="Dvořák",
                    items=[("MERCH-TEE-WHT-M", 1, "590.00")],
                    payment_method=PaymentMethod.DOBIRKA if idx % 2 else PaymentMethod.ONLINE,
                    carrier_code=carrier,
                ),
                now - timedelta(minutes=30),
            )
            if idx % 2 == 0:
                await pay_order(sessions, services, o, Decimal("590.00"), now - timedelta(minutes=29))
            await worker.run_due_jobs(now)
            await pick_order(sessions, services, o.id, sklad_actor)
            await pack_order(sessions, services, o.id, sklad_actor, now - timedelta(minutes=20))
            await worker.run_due_jobs(now)
            async with sessions() as session:
                shp = (await session.scalars(select(Shipment).where(Shipment.order_id == o.id))).one()
                handover_info.append((carrier.value, o.order_number, shp.tracking_number or ""))

        # 7d. /warehouse/returns (2 VRACENA orders + 2 PREDANA_DOPRAVCI for deliver & manual intake)
        ret_live_cod = await create_order(
            sessions,
            services,
            make_order_input(
                tag="ret-live-cod",
                email="monika.kralova@example.cz",
                first_name="Monika",
                last_name="Králová",
                items=[("MERCH-TEE-WHT-M", 2, "590.00"), ("MERCH-MUG-LOGO", 1, "249.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.PPL,
            ),
            now - timedelta(hours=3),
        )
        await worker.run_due_jobs(now)
        await pick_order(sessions, services, ret_live_cod.id, sklad_actor)
        await pack_order(sessions, services, ret_live_cod.id, sklad_actor, now - timedelta(hours=2))
        await worker.run_due_jobs(now)
        trn_ret_1 = await handover_order(
            sessions, services, ret_live_cod.id, sklad_actor, now - timedelta(hours=1)
        )
        await return_order(sessions, services, trn_ret_1)

        ret_live_online = await create_order(
            sessions,
            services,
            make_order_input(
                tag="ret-live-online",
                email="ales.novak@example.cz",
                first_name="Aleš",
                last_name="Novák",
                items=[("MERCH-CAP-BLK", 1, "390.00")],
                payment_method=PaymentMethod.ONLINE,
                carrier_code=CarrierCode.ZASILKOVNA,
            ),
            now - timedelta(hours=3),
        )
        await pay_order(
            sessions, services, ret_live_online, Decimal("390.00"), now - timedelta(hours=2, minutes=55)
        )
        await worker.run_due_jobs(now)
        await pick_order(sessions, services, ret_live_online.id, sklad_actor)
        await pack_order(sessions, services, ret_live_online.id, sklad_actor, now - timedelta(hours=2))
        await worker.run_due_jobs(now)
        trn_ret_2 = await handover_order(
            sessions, services, ret_live_online.id, sklad_actor, now - timedelta(hours=1)
        )
        await return_order(sessions, services, trn_ret_2)

        # 2 PREDANA_DOPRAVCI orders: 1 for `scripts.demo deliver`, 1 for manual intake (UC-05 alt 2a)
        predana_deliver = await create_order(
            sessions,
            services,
            make_order_input(
                tag="predana-deliver",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-HOODIE-BLK-M", 1, "1290.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.PPL,
            ),
            now - timedelta(hours=2),
        )
        await worker.run_due_jobs(now)
        await pick_order(sessions, services, predana_deliver.id, sklad_actor)
        await pack_order(
            sessions, services, predana_deliver.id, sklad_actor, now - timedelta(hours=1, minutes=30)
        )
        await worker.run_due_jobs(now)
        trn_deliver = await handover_order(
            sessions, services, predana_deliver.id, sklad_actor, now - timedelta(minutes=40)
        )

        predana_manual_ret = await create_order(
            sessions,
            services,
            make_order_input(
                tag="predana-manual-ret",
                email="karel.dvorak@example.cz",
                first_name="Karel",
                last_name="Dvořák",
                items=[("MERCH-TEE-BLK-L", 1, "590.00")],
                payment_method=PaymentMethod.DOBIRKA,
                carrier_code=CarrierCode.DPD,
            ),
            now - timedelta(hours=2),
        )
        await worker.run_due_jobs(now)
        await pick_order(sessions, services, predana_manual_ret.id, sklad_actor)
        await pack_order(
            sessions, services, predana_manual_ret.id, sklad_actor, now - timedelta(hours=1, minutes=30)
        )
        await worker.run_due_jobs(now)
        trn_manual_ret = await handover_order(
            sessions, services, predana_manual_ret.id, sklad_actor, now - timedelta(minutes=40)
        )

        # Summary printout for defense cheat-sheet
        base_url = settings.public_base_url.rstrip("/")
        print("\n=== DEFENSE SCENARIOS SEEDED ===")
        print(f"Delivered sample w/ PDF invoice: {delivered_sample_number}")
        print(f"Canceled (late refund FR-07):    {canc_unpaid.order_number}")
        print(f"Canceled (OM rejected):          {canc_om.order_number}")
        print("\n[ORDER_MANAGER - /exceptions]")
        print(f"  RIZIKO (SLA BREACHED RED):     {exc_sla.order_number}")
        print(f"  RIZIKO (Kral history 2+2):     {exc_kral.order_number}")
        print(f"  RIZIKO (V_RESENI Marketa):     {exc_claimed.order_number}")
        print(f"  RIZIKO (BLACKLIST R7=100):     {exc_black.order_number}")
        print(f"  PLATBA_NESOULAD (1000/1770):   {exc_pay.order_number}")
        print(f"  CHYBI_ZBOZI:                   {exc_missing.order_number}")
        print(f"  INTEGRACE (503 retry):         {exc_int.order_number}")
        print("\n[LIVE WAITING TIMERS]")
        print(f"  CEKA_NA_PLATBU #1 (2470 Kč):   {wait_pay_1.order_number}")
        print(f"  CEKA_NA_PLATBU #2 (780 Kč):    {wait_pay_2.order_number}")
        print(f"  COD #1 ({cod_1.order_number}): {base_url}/cod/confirm/{cod_token_1}")
        print(f"  COD #2 ({cod_2.order_number}): {base_url}/cod/confirm/{cod_token_2}")
        print("\n[SKLADNIK - /warehouse/picking]")
        print(f"  Pick #1 ({pick_1.order_number}): {await load_picking_summary(sessions, pick_1.id)}")
        print(f"  Pick #2 ({pick_2.order_number}, DROP): {await load_picking_summary(sessions, pick_2.id)}")
        print(f"  Pick #3 ({pick_3.order_number}): {await load_picking_summary(sessions, pick_3.id)}")
        print("\n[SKLADNIK - /warehouse/packing]")
        pack1_sum = await load_picking_summary(sessions, pack_1.id)
        pack2_sum = await load_picking_summary(sessions, pack_2.id)
        pack3_sum = await load_picking_summary(sessions, pack_3_wait_label.id)
        print(f"  Pack #1 ({pack_1.order_number}, PPL): {pack1_sum}")
        print(f"  Pack #2 ({pack_2.order_number}, ZASILKOVNA): {pack2_sum}")
        print(f"  Pack #3 ({pack_3_wait_label.order_number}, WAITING_FOR_LABEL): {pack3_sum}")
        print("\n[SKLADNIK - /warehouse/handover]")
        for carrier_name, order_num, trk in handover_info:
            print(f"  {carrier_name:10s} | {order_num} | {trk}")
        print("\n[SKLADNIK - /warehouse/returns & PREDANA_DOPRAVCI]")
        print(f"  VRACENA COD (split dmg/ok):    {ret_live_cod.order_number} | {trn_ret_1}")
        print(f"  VRACENA ONLINE:                {ret_live_online.order_number} | {trn_ret_2}")
        print(f"  PREDANA (for demo deliver):    {predana_deliver.order_number} | {trn_deliver}")
        print(f"  PREDANA (manual intake 2a F9): {predana_manual_ret.order_number} | {trn_manual_ret}")
    finally:
        await engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed defense demo scenarios into orderhub_dev.")
    parser.add_argument("--reset", action="store_true", help="Truncate tables and wipe backend/var first.")
    args = parser.parse_args()
    settings = get_settings()
    if settings.environment == "production":
        raise SystemExit("Refusing to seed defense scenarios in production.")
    asyncio.run(seed_all(settings, reset=args.reset))


if __name__ == "__main__":
    main()
