import type { Address, OrderDetail, Risk } from "../models/dto";
import { formatDateTime, formatMoney, formatTimestamp, lineTotal } from "./formatting";

const ADDRESS_FIELDS = ["street", "city", "postalCode", "country"] as const;
type AddressField = (typeof ADDRESS_FIELDS)[number];

export interface AddressFieldRow {
  field: AddressField;
  shipping: string;
  billing: string;
  differs: boolean;
}

export interface RiskViewModel {
  score: number;
  routingPath: string;
  rulesVersion: number;
  rules: { code: string; description: string; points: string }[];
  pointsTotal: number;
  /** The rules add up to more than the maximum score. */
  capped: boolean;
}

/** Same idea as rule R5: case and spacing do not make two addresses different. */
function normalizeField(field: AddressField, value: string): string {
  return value
    .trim()
    .replace(/\s+/g, field === "postalCode" ? "" : " ")
    .toLocaleLowerCase("cs");
}

export function compareAddresses(shipping: Address, billing: Address): AddressFieldRow[] {
  return ADDRESS_FIELDS.map((field) => ({
    field,
    shipping: shipping[field],
    billing: billing[field],
    differs: normalizeField(field, shipping[field]) !== normalizeField(field, billing[field]),
  }));
}

export function presentRisk(risk: Risk): RiskViewModel {
  const pointsTotal = risk.appliedRules.reduce((sum, rule) => sum + rule.points, 0);
  return {
    score: risk.score,
    routingPath: risk.routingPath,
    rulesVersion: risk.rulesVersion,
    rules: risk.appliedRules.map((rule) => ({ ...rule, points: `+${rule.points}` })),
    pointsTotal,
    capped: pointsTotal > risk.score,
  };
}

const optionalTime = (value: string | null): string | null => (value === null ? null : formatDateTime(value));

export type OrderViewModel = ReturnType<typeof presentOrder>;

export function presentOrder(order: OrderDetail) {
  const addresses = compareAddresses(order.shippingAddress, order.billingAddress);
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    eshopOrderId: order.eshopOrderId,
    status: order.status,
    cancelReason: order.cancelReason,
    paymentMethod: order.paymentMethod,
    routingPath: order.routingPath,
    carrierCode: order.carrierCode,
    isLimitedDrop: order.isLimitedDrop,
    total: formatMoney(order.totalAmount),
    createdAt: formatDateTime(order.createdAt),
    customer: {
      name: `${order.customer.firstName} ${order.customer.lastName}`.trim(),
      email: order.customer.email,
      phone: order.customer.phone,
    },
    addresses,
    addressesDiffer: addresses.some((row) => row.differs),
    items: order.items.map((item) => ({
      id: item.id,
      sku: item.sku,
      ean: item.ean,
      name: item.name,
      location: item.location,
      quantity: item.quantity,
      picked: `${item.scannedQuantity}/${item.quantity}`,
      unitPrice: formatMoney(item.unitPrice),
      lineTotal: lineTotal(item.unitPrice, item.quantity),
    })),
    payments: order.payments.map((payment) => ({
      id: payment.id,
      type: payment.paymentType,
      amount: formatMoney(payment.amount),
      status: payment.status,
      needsAttention: payment.status === "NESOULAD",
      externalId: payment.externalId,
      receivedAt: formatDateTime(payment.receivedAt),
    })),
    risk: order.risk && presentRisk(order.risk),
    shipment: order.shipment && {
      ...order.shipment,
      handedOverAt: optionalTime(order.shipment.handedOverAt),
      deliveredAt: optionalTime(order.shipment.deliveredAt),
    },
    notifications: order.notifications.map((item) => ({
      id: item.id,
      channel: item.channel,
      template: item.templateCode,
      recipient: item.recipient,
      status: item.status,
      failed: item.status === "CHYBA",
      errorDetail: item.errorDetail,
      sentAt: formatDateTime(item.sentAt),
    })),
    history: order.history.map((entry, index) => ({
      key: `${index}-${entry.occurredAt}`,
      occurredAt: formatTimestamp(entry.occurredAt),
      action: entry.action,
      oldStatus: entry.oldStatus,
      newStatus: entry.newStatus,
      actor: entry.actor,
      bySystem: entry.actor.toUpperCase() === "SYSTEM",
    })),
  };
}
