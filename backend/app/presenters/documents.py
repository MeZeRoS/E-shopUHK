"""PDF documents with Czech characters."""

import io
from functools import lru_cache
from pathlib import Path

from reportlab.graphics.barcode.code128 import Code128
from reportlab.lib.pagesizes import A6
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

from app.ports.interfaces import BookingRequest
from app.presenters.formatting import format_czk

FONT = "DejaVuSans"
FONT_BOLD = "DejaVuSans-Bold"
FONT_DIR = Path(__file__).resolve().parent.parent / "assets" / "fonts"


@lru_cache
def register_fonts() -> None:
    for name in (FONT, FONT_BOLD):
        pdfmetrics.registerFont(TTFont(name, FONT_DIR / f"{name}.ttf"))
    # Lets <b> in paragraphs use the bold file.
    pdfmetrics.registerFontFamily(FONT, normal=FONT, bold=FONT_BOLD, italic=FONT, boldItalic=FONT_BOLD)


def render_label(tracking_number: str, request: BookingRequest) -> bytes:
    register_fonts()
    buffer = io.BytesIO()
    canvas = Canvas(buffer, pagesize=A6)
    width, height = A6
    canvas.setFont(FONT_BOLD, 20)
    canvas.drawString(8 * mm, height - 15 * mm, request.carrier.value)
    canvas.setFont(FONT, 10)
    canvas.drawRightString(width - 8 * mm, height - 14 * mm, f"Objednávka {request.reference}")
    address = request.address
    lines = [
        request.recipient_name,
        address["street"],
        f"{address['postal_code']} {address['city']}",
        address["country"],
        request.phone,
    ]
    canvas.setFont(FONT, 12)
    for index, line in enumerate(lines):
        canvas.drawString(8 * mm, height - (30 + 7 * index) * mm, line[:45])
    canvas.setFont(FONT_BOLD, 12)
    canvas.drawString(8 * mm, height - 72 * mm, f"Hmotnost: {request.weight_g} g")
    if request.cod_amount is not None:
        canvas.drawString(8 * mm, height - 80 * mm, f"DOBÍRKA: {format_czk(request.cod_amount)}")
    barcode = Code128(tracking_number, barHeight=22 * mm, barWidth=0.42 * mm)
    barcode.drawOn(canvas, (width - barcode.width) / 2, 22 * mm)
    canvas.setFont(FONT_BOLD, 14)
    canvas.drawCentredString(width / 2, 12 * mm, tracking_number)
    canvas.save()
    return buffer.getvalue()
