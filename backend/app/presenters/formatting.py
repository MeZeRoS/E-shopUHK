from datetime import datetime
from decimal import Decimal

from app.clock import PRAGUE

NBSP = " "


def format_czk(amount: Decimal) -> str:
    """1234.5 -> '1 234,50 Kč' with non-breaking spaces."""
    return f"{amount:,.2f}".replace(",", NBSP).replace(".", ",") + f"{NBSP}Kč"


def format_datetime(moment: datetime) -> str:
    local = moment.astimezone(PRAGUE)
    return f"{local.day}. {local.month}. {local.year} {local:%H:%M}"
