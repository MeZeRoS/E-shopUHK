"""Wires services to their ports. Built once per process."""

from dataclasses import dataclass

from app.config import Settings
from app.ports.interfaces import Ports
from app.services.admin import AdminService
from app.services.auth import AuthService
from app.services.carrier_events import CarrierWebhookService, InvoicingService
from app.services.cod_verification import CodVerificationService
from app.services.exceptions_service import ExceptionService
from app.services.maintenance import MonitoringService
from app.services.notifications import NotificationService
from app.services.order_intake import OrderIntakeService
from app.services.payments import PaymentService
from app.services.preparation import PreparationService
from app.services.triage import OrderTriageService
from app.services.warehouse import HandoverService, PackingService, PickingService, ReturnService


@dataclass(frozen=True)
class Services:
    admin: AdminService
    auth: AuthService
    carrier_events: CarrierWebhookService
    cod: CodVerificationService
    exceptions: ExceptionService
    handover: HandoverService
    intake: OrderIntakeService
    invoicing: InvoicingService
    monitoring: MonitoringService
    notifications: NotificationService
    packing: PackingService
    payments: PaymentService
    picking: PickingService
    preparation: PreparationService
    returns: ReturnService


def build_services(settings: Settings, ports: Ports) -> Services:
    cod = CodVerificationService(settings.outbox_encryption_key)
    triage = OrderTriageService(cod)
    invoicing = InvoicingService(ports.accounting)
    return Services(
        admin=AdminService(),
        auth=AuthService(settings.session_secret, settings.session_hours),
        carrier_events=CarrierWebhookService(invoicing),
        cod=cod,
        exceptions=ExceptionService(),
        handover=HandoverService(),
        intake=OrderIntakeService(triage),
        invoicing=invoicing,
        monitoring=MonitoringService(ports.notifications),
        notifications=NotificationService(ports.notifications, cod, settings.public_base_url),
        packing=PackingService(),
        payments=PaymentService(triage, ports.payments),
        picking=PickingService(),
        preparation=PreparationService(ports.carrier, ports.printer),
        returns=ReturnService(),
    )
