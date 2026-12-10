"""Czech customer and manager messages (IF-03, NFR-11)."""

from dataclasses import dataclass
from typing import Any

from jinja2 import Environment, StrictUndefined

from app.domain.enums import TemplateCode as T

_env = Environment(undefined=StrictUndefined, autoescape=False, trim_blocks=True)  # noqa: S701 - plain text

_GREETING = "Dobrý den,\n\n"
_SIGNATURE = "\n\nDěkujeme,\nVáš e-shop"


@dataclass(frozen=True)
class Template:
    subject: str
    email: str
    sms: str | None = None


TEMPLATES: dict[T, Template] = {
    T.CANCEL_OUT_OF_STOCK: Template(
        "Objednávka {{ order_number }} byla zrušena – zboží není skladem",
        _GREETING
        + "omlouváme se, ale objednávku {{ order_number }} jsme museli zrušit. Tyto položky nejsou skladem:\n"
        "{% for name in unavailable %}- {{ name }}\n{% endfor %}" + _SIGNATURE,
    ),
    T.CANCEL_UNPAID: Template(
        "Objednávka {{ order_number }} byla zrušena – nepřijali jsme platbu",
        _GREETING
        + "objednávku {{ order_number }} jsme zrušili, protože jsme včas nepřijali platbu {{ amount }}. "
        "Pokud platba dorazí později, automaticky ji vrátíme." + _SIGNATURE,
    ),
    T.COD_VERIFICATION: Template(
        "Potvrďte prosím objednávku {{ order_number }} na dobírku",
        _GREETING
        + "potvrďte prosím objednávku {{ order_number }} na dobírku za {{ amount }}:\n{{ link }}\n\n"
        "Odkaz platí do {{ expires_at }}. Bez potvrzení objednávku zrušíme." + _SIGNATURE,
        "Potvrdte objednavku {{ order_number }} na dobirku: {{ link }}",
    ),
    T.CANCEL_COD_EXPIRED: Template(
        "Objednávka {{ order_number }} byla zrušena – dobírka nebyla potvrzena",
        _GREETING
        + "objednávku {{ order_number }} jsme zrušili, protože dobírka nebyla včas potvrzena."
        + _SIGNATURE,
    ),
    T.CANCEL_REJECTED_OM: Template(
        "Objednávka {{ order_number }} byla zrušena",
        _GREETING + "objednávku {{ order_number }} bohužel nemůžeme vyřídit a zrušili jsme ji. "
        "Přijaté online platby vrátíme na váš účet." + _SIGNATURE,
    ),
    T.SHIPMENT_TRACKING: Template(
        "Objednávka {{ order_number }} je připravena k odeslání",
        _GREETING + "objednávka {{ order_number }} je zabalená a předáme ji dopravci {{ carrier }}.\n"
        "Číslo zásilky: {{ tracking_number }}" + _SIGNATURE,
    ),
    T.ORDER_DELIVERED_INVOICE: Template(
        "Objednávka {{ order_number }} byla doručena – faktura {{ invoice_number }}",
        _GREETING + "objednávka {{ order_number }} byla doručena. V příloze posíláme fakturu "
        "{{ invoice_number }} na částku {{ amount }}." + _SIGNATURE,
    ),
    T.SLA_BREACH_ALERT: Template(
        "Překročena lhůta výjimky u objednávky {{ order_number }}",
        "Výjimka {{ detail }} u objednávky {{ order_number }} nebyla vyřešena ve stanovené lhůtě.",
    ),
    T.INTEGRATION_ALERT: Template(
        "Selhání integrace u objednávky {{ order_number }}",
        "U objednávky {{ order_number }} selhala úloha: {{ detail }}. Zkontrolujte frontu výjimek a worker.",
    ),
}


def render(code: T, context: dict[str, Any], *, sms: bool) -> tuple[str, str]:
    template = TEMPLATES[code]
    body = template.sms if sms else template.email
    if body is None:
        raise ValueError(f"Template {code} has no SMS version")
    return _env.from_string(template.subject).render(context), _env.from_string(body).render(context)
