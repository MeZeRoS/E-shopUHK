"""Invoice as PDF, ISDOC XML and accounting JSON. Prices include 21 % VAT."""

import io
import uuid
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.db.models import Invoice, Order
from app.domain.enums import PaymentMethod
from app.presenters.documents import FONT, FONT_BOLD, register_fonts
from app.presenters.formatting import format_czk

VAT_PERCENT = Decimal(21)
CENT = Decimal("0.01")
ISDOC_NS = "http://isdoc.cz/namespace/2013"

# Fictional company. Replace before real use.
SELLER = {
    "name": "OrderHub Merch s.r.o. (ukázková společnost)",
    "company_id": "00000000",
    "vat_id": "CZ00000000",
    "street": "Ukázková 1",
    "city": "Hradec Králové",
    "postal_code": "50003",
    "country": "CZ",
}


def split_vat(gross: Decimal) -> tuple[Decimal, Decimal]:
    """Return (net, vat) that always add up to the gross amount."""
    net = (gross * 100 / (100 + VAT_PERCENT)).quantize(CENT, ROUND_HALF_UP)
    return net, gross - net


@dataclass(frozen=True)
class InvoiceLine:
    sku: str
    name: str
    quantity: int
    unit_price: Decimal

    @property
    def total(self) -> Decimal:
        return self.unit_price * self.quantity


@dataclass(frozen=True)
class InvoiceData:
    number: str
    order_number: str
    issue_date: date
    tax_date: date
    customer_name: str
    address: dict[str, str]
    cod: bool
    lines: tuple[InvoiceLine, ...]
    total: Decimal

    @classmethod
    def from_order(cls, order: Order, number: str, issue_date: date, tax_date: date) -> "InvoiceData":
        return cls(
            number=number,
            order_number=order.order_number,
            issue_date=issue_date,
            tax_date=tax_date,
            customer_name=f"{order.customer.first_name} {order.customer.last_name}",
            address=order.billing_address,
            cod=order.payment_method is PaymentMethod.DOBIRKA,
            lines=tuple(
                InvoiceLine(item.product.sku, item.product.name, item.quantity, item.unit_price)
                for item in order.items
            ),
            total=order.total_amount,
        )


def _date(value: date) -> str:
    return f"{value.day}. {value.month}. {value.year}"


def table(rows: list[list[str | Flowable]], widths: list[float], numeric_from: int) -> Table:
    style = TableStyle(
        [
            ("FONT", (0, 0), (-1, -1), FONT, 9),
            ("FONT", (0, 0), (-1, 0), FONT_BOLD, 9),
            ("LINEBELOW", (0, 0), (-1, 0), 1, colors.black),
            ("LINEBELOW", (0, 1), (-1, -1), 0.25, colors.lightgrey),
            ("ALIGN", (numeric_from, 0), (-1, -1), "RIGHT"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]
    )
    return Table(rows, colWidths=[width * mm for width in widths], style=style, repeatRows=1)


def build_pdf(title: str, story: list[Flowable]) -> bytes:
    buffer = io.BytesIO()
    SimpleDocTemplate(
        buffer, pagesize=A4, title=title, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=18 * mm
    ).build(story)
    return buffer.getvalue()


def paragraph_styles() -> tuple[ParagraphStyle, ParagraphStyle]:
    register_fonts()
    heading = ParagraphStyle("heading", fontName=FONT_BOLD, fontSize=16, leading=22)
    return heading, ParagraphStyle("body", fontName=FONT, fontSize=10, leading=14)


def render_invoice(data: InvoiceData) -> bytes:
    heading, body = paragraph_styles()
    net, vat = split_vat(data.total)
    address = {key: escape(value) for key, value in data.address.items()}
    seller = (
        f"<b>Dodavatel</b><br/>{SELLER['name']}<br/>{SELLER['street']}<br/>"
        f"{SELLER['postal_code']} {SELLER['city']}<br/>"
        f"IČO: {SELLER['company_id']}<br/>DIČ: {SELLER['vat_id']}"
    )
    buyer = (
        f"<b>Odběratel</b><br/>{escape(data.customer_name)}<br/>{address['street']}<br/>"
        f"{address['postal_code']} {address['city']}<br/>{address['country']}"
    )
    cell = ParagraphStyle("cell", fontName=FONT, fontSize=9, leading=11)
    rows: list[list[str | Flowable]] = [["Položka", "Množství", "Cena za kus", "Celkem s DPH"]]
    rows += [
        [
            Paragraph(escape(line.name), cell),
            f"{line.quantity} ks",
            format_czk(line.unit_price),
            format_czk(line.total),
        ]
        for line in data.lines
    ]
    payment = "dobírka" if data.cod else "online platba"
    return build_pdf(
        f"Faktura {data.number}",
        [
            Paragraph(f"Faktura – daňový doklad {data.number}", heading),
            Paragraph(f"Objednávka {data.order_number}", body),
            Spacer(1, 6 * mm),
            Table(
                [[Paragraph(seller, body), Paragraph(buyer, body)]],
                colWidths=[87 * mm, 87 * mm],
                style=TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP")]),
            ),
            Spacer(1, 6 * mm),
            Paragraph(
                f"Datum vystavení: {_date(data.issue_date)}<br/>"
                f"Datum uskutečnění zdanitelného plnění: {_date(data.tax_date)}<br/>"
                f"Způsob úhrady: {payment}",
                body,
            ),
            Spacer(1, 6 * mm),
            table(rows, [84, 22, 32, 36], 1),
            Spacer(1, 6 * mm),
            Paragraph(f"Základ DPH {VAT_PERCENT} %: {format_czk(net)}", body),
            Paragraph(f"DPH {VAT_PERCENT} %: {format_czk(vat)}", body),
            Paragraph(f"Celkem: {format_czk(data.total)}", heading),
            Paragraph("Uhrazeno, neplaťte.", body),
        ],
    )


def _party(
    parent: ET.Element, tag: str, name: str, address: dict[str, str], company_id: str, vat: str
) -> None:
    party = ET.SubElement(ET.SubElement(parent, tag), "Party")
    ET.SubElement(ET.SubElement(party, "PartyIdentification"), "ID").text = company_id
    ET.SubElement(ET.SubElement(party, "PartyName"), "Name").text = name
    postal = ET.SubElement(party, "PostalAddress")
    ET.SubElement(postal, "StreetName").text = address["street"]
    ET.SubElement(postal, "BuildingNumber").text = ""
    ET.SubElement(postal, "CityName").text = address["city"]
    ET.SubElement(postal, "PostalZone").text = address["postal_code"]
    country = ET.SubElement(postal, "Country")
    ET.SubElement(country, "IdentificationCode").text = address["country"]
    ET.SubElement(country, "Name").text = ""
    if vat:
        scheme = ET.SubElement(party, "PartyTaxScheme")
        ET.SubElement(scheme, "CompanyID").text = vat
        ET.SubElement(scheme, "TaxScheme").text = "VAT"


def _fields(parent: ET.Element, values: dict[str, object]) -> None:
    for tag, value in values.items():
        ET.SubElement(parent, tag).text = str(value)


def build_isdoc(data: InvoiceData) -> str:
    net, vat = split_vat(data.total)
    root = ET.Element("Invoice", {"xmlns": ISDOC_NS, "version": "6.0.1"})
    _fields(
        root,
        {
            "DocumentType": 1,
            "ID": data.number,
            "UUID": str(uuid.uuid5(uuid.NAMESPACE_URL, f"orderhub:{data.number}")).upper(),
            "IssueDate": data.issue_date.isoformat(),
            "TaxPointDate": data.tax_date.isoformat(),
            "VATApplicable": "true",
            "ElectronicPossibilityAgreementReference": "",
            "Note": f"Objednávka {data.order_number}",
            "LocalCurrencyCode": "CZK",
            "CurrRate": 1,
            "RefCurrRate": 1,
        },
    )
    _party(root, "AccountingSupplierParty", SELLER["name"], SELLER, SELLER["company_id"], SELLER["vat_id"])
    _party(root, "AccountingCustomerParty", data.customer_name, data.address, "", "")
    lines = ET.SubElement(root, "InvoiceLines")
    for index, item in enumerate(data.lines, start=1):
        line_net, line_vat = split_vat(item.total)
        unit_net, _ = split_vat(item.unit_price)
        line = ET.SubElement(lines, "InvoiceLine")
        ET.SubElement(line, "ID").text = str(index)
        ET.SubElement(line, "InvoicedQuantity", {"unitCode": "ks"}).text = str(item.quantity)
        _fields(
            line,
            {
                "LineExtensionAmount": line_net,
                "LineExtensionAmountTaxInclusive": item.total,
                "LineExtensionTaxAmount": line_vat,
                "UnitPrice": unit_net,
                "UnitPriceTaxInclusive": item.unit_price,
            },
        )
        _fields(
            ET.SubElement(line, "ClassifiedTaxCategory"), {"Percent": VAT_PERCENT, "VATCalculationMethod": 1}
        )
        description = ET.SubElement(line, "Item")
        ET.SubElement(description, "Description").text = item.name
        ET.SubElement(ET.SubElement(description, "SellersItemIdentification"), "ID").text = item.sku
    tax = ET.SubElement(root, "TaxTotal")
    subtotal = ET.SubElement(tax, "TaxSubTotal")
    _fields(
        subtotal,
        {
            "TaxableAmount": net,
            "TaxAmount": vat,
            "TaxInclusiveAmount": data.total,
            "AlreadyClaimedTaxableAmount": 0,
            "AlreadyClaimedTaxAmount": 0,
            "AlreadyClaimedTaxInclusiveAmount": 0,
            "DifferenceTaxableAmount": net,
            "DifferenceTaxAmount": vat,
            "DifferenceTaxInclusiveAmount": data.total,
        },
    )
    ET.SubElement(ET.SubElement(subtotal, "TaxCategory"), "Percent").text = str(VAT_PERCENT)
    ET.SubElement(tax, "TaxAmount").text = str(vat)
    _fields(
        ET.SubElement(root, "LegalMonetaryTotal"),
        {
            "TaxExclusiveAmount": net,
            "TaxInclusiveAmount": data.total,
            "AlreadyClaimedTaxExclusiveAmount": 0,
            "AlreadyClaimedTaxInclusiveAmount": 0,
            "DifferenceTaxExclusiveAmount": net,
            "DifferenceTaxInclusiveAmount": data.total,
            "PayableRoundingAmount": 0,
            "PaidDepositsAmount": 0,
            "PayableAmount": data.total,
        },
    )
    return ET.tostring(root, encoding="unicode", xml_declaration=True)


def accounting_document(invoice: Invoice, order_number: str) -> dict[str, Any]:
    net, vat = split_vat(invoice.total_amount)
    return {
        "invoiceNumber": invoice.invoice_number,
        "orderNumber": order_number,
        "issueDate": invoice.issue_date.isoformat(),
        "taxDate": invoice.tax_date.isoformat(),
        "currency": "CZK",
        "netAmount": str(net),
        "vatAmount": str(vat),
        "totalAmount": str(invoice.total_amount),
    }


@dataclass(frozen=True)
class ProtocolRow:
    order_number: str
    tracking_number: str
    weight_g: int | None
    cod_amount: Decimal | None


def render_protocol(
    protocol_id: uuid.UUID, carrier: str, handed_over: str, parcels: list[ProtocolRow]
) -> bytes:
    heading, body = paragraph_styles()
    rows: list[list[str | Flowable]] = [["Č.", "Číslo zásilky", "Objednávka", "Hmotnost", "Dobírka"]]
    for index, parcel in enumerate(parcels, start=1):
        cod = format_czk(parcel.cod_amount) if parcel.cod_amount is not None else "–"
        rows.append(
            [str(index), parcel.tracking_number, parcel.order_number, f"{parcel.weight_g or 0} g", cod]
        )
    return build_pdf(
        f"Předávací protokol {protocol_id}",
        [
            Paragraph(f"Předávací protokol – {carrier}", heading),
            Paragraph(
                f"Protokol: {protocol_id}<br/>Předáno: {handed_over}<br/>Zásilek: {len(parcels)}", body
            ),
            Spacer(1, 6 * mm),
            table(rows, [12, 56, 40, 30, 36], 3),
            Spacer(1, 25 * mm),
            Paragraph("Předal: ______________________     Převzal: ______________________", body),
        ],
    )
