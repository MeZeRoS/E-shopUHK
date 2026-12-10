"""Gapless yearly numbering: the counter row stays locked until the transaction ends."""

from datetime import datetime

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.clock import PRAGUE
from app.db.models import YearlySequence


async def _next_value(session: AsyncSession, name: str, year: int) -> int:
    statement = (
        insert(YearlySequence)
        .values(sequence_name=name, year=year, last_value=1)
        .on_conflict_do_update(
            index_elements=[YearlySequence.sequence_name, YearlySequence.year],
            set_={"last_value": YearlySequence.last_value + 1},
        )
        .returning(YearlySequence.last_value)
    )
    return (await session.execute(statement)).scalar_one()


async def next_order_number(session: AsyncSession, now: datetime) -> str:
    year = now.astimezone(PRAGUE).year
    return f"{year}-{await _next_value(session, 'order', year):06d}"


async def next_invoice_number(session: AsyncSession, now: datetime) -> str:
    year = now.astimezone(PRAGUE).year
    return f"FV{year}{await _next_value(session, 'invoice', year):05d}"
