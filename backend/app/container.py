"""Wires services to their ports. Built once per process."""

from dataclasses import dataclass

from app.config import Settings
from app.ports.interfaces import Ports
from app.services.cod_verification import CodVerificationService
from app.services.notifications import NotificationService
from app.services.order_intake import OrderIntakeService
from app.services.payments import PaymentService
from app.services.preparation import PreparationService
from app.services.triage import OrderTriageService


@dataclass(frozen=True)
class Services:
    cod: CodVerificationService
    intake: OrderIntakeService
    payments: PaymentService
    preparation: PreparationService
    notifications: NotificationService


def build_services(settings: Settings, ports: Ports) -> Services:
    cod = CodVerificationService(settings.outbox_encryption_key)
    triage = OrderTriageService(cod)
    return Services(
        cod=cod,
        intake=OrderIntakeService(triage),
        payments=PaymentService(triage, ports.payments),
        preparation=PreparationService(ports.carrier, ports.printer),
        notifications=NotificationService(ports.notifications, cod, settings.public_base_url),
    )
