"""Deterministic demo data. Safe to run again: existing rows are left unchanged.

Run with `uv run python -m scripts.seed_dev_data`.
"""

import asyncio

from pwdlib import PasswordHash
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db.models import Product, RiskRule, StockItem, SystemSetting, User
from app.db.repositories.runtime_config import DEFAULT_RULES, DEFAULT_SETTINGS
from app.db.session import create_engine, create_session_factory
from app.domain.enums import Role

# Local demo accounts only. In production the script loads just the configuration.
DEMO_PASSWORD = "OrderHub-demo-2026"
DEMO_USERS = (
    ("admin@orderhub.example", "Alena Adminová", Role.ADMIN),
    ("manager@orderhub.example", "Ondřej Manažer", Role.ORDER_MANAGER),
    ("manager2@orderhub.example", "Markéta Manažerová", Role.ORDER_MANAGER),
    ("sklad@orderhub.example", "Standa Skladník", Role.SKLADNIK),
)

SIZES = ("S", "M", "L", "XL", "XXL")
# SKU prefix, name, weight in grams, aisle, stock per size
SIZED_PRODUCTS = (
    ("MERCH-TEE-WHT", "Tričko bílé", 180, "A-01", 60),
    ("MERCH-TEE-BLK", "Tričko černé", 180, "A-02", 60),
    ("MERCH-HOODIE-BLK", "Mikina černá", 620, "B-01", 30),
    ("MERCH-HOODIE-GRY", "Mikina šedá", 620, "B-02", 30),
    ("DROP-HOODIE-2026", "Limitovaná mikina Drop 2026", 680, "C-01", 5),
)
SINGLE_PRODUCTS = (
    ("MERCH-CAP-BLK", "Kšiltovka černá", 110, "D-01-01", 40),
    ("MERCH-MUG-LOGO", "Hrnek s logem", 350, "D-01-02", 50),
    ("MERCH-TOTE-NAT", "Plátěná taška", 90, "D-02-01", 80),
    ("MERCH-SOCKS-LOGO", "Ponožky s logem", 60, "D-02-02", 0),
)


def ean13(number: int) -> str:
    """Build a valid EAN-13 with the Czech prefix 859."""
    body = f"859{number:09d}"
    total = sum(int(digit) * (3 if index % 2 else 1) for index, digit in enumerate(body))
    return f"{body}{-total % 10}"


def catalogue() -> list[tuple[str, str, int, str, int]]:
    rows = [
        (f"{sku}-{size}", f"{name} {size}", weight, f"{aisle}-{index:02d}", stock)
        for sku, name, weight, aisle, stock in SIZED_PRODUCTS
        for index, size in enumerate(SIZES, start=1)
    ]
    return rows + list(SINGLE_PRODUCTS)


async def seed_configuration(session: AsyncSession) -> None:
    for rule in DEFAULT_RULES:
        await session.execute(
            insert(RiskRule)
            .values(
                code=rule.code,
                description=rule.description,
                points=rule.points,
                parameter=rule.parameter,
                is_active=rule.is_active,
            )
            # Administrators cannot edit descriptions, so only these follow the code.
            .on_conflict_do_update(index_elements=[RiskRule.code], set_={"description": rule.description})
        )
    for key, value in DEFAULT_SETTINGS.items():
        await session.execute(insert(SystemSetting).values(key=key, value=value).on_conflict_do_nothing())


async def seed_catalogue(session: AsyncSession) -> None:
    existing = set(await session.scalars(select(Product.sku)))
    for number, (sku, name, weight, location, stock) in enumerate(catalogue(), start=1):
        if sku in existing:
            continue
        product = Product(sku=sku, ean=ean13(number), name=name, weight_g=weight, location=location)
        session.add(product)
        await session.flush()
        session.add(StockItem(product_id=product.id, on_hand=stock))


async def seed_users(session: AsyncSession) -> None:
    existing = set(await session.scalars(select(User.email)))
    hasher = PasswordHash.recommended()
    for email, name, role in DEMO_USERS:
        if email not in existing:
            session.add(
                User(email=email, full_name=name, role=role, password_hash=hasher.hash(DEMO_PASSWORD))
            )


async def main() -> None:
    settings = get_settings()
    engine = create_engine(settings.database_url)
    async with create_session_factory(engine).begin() as session:
        await seed_configuration(session)
        if settings.environment != "production":
            await seed_catalogue(session)
            await seed_users(session)
    await engine.dispose()
    print("Configuration is ready." if settings.environment == "production" else "Demo data is ready.")


if __name__ == "__main__":
    asyncio.run(main())
