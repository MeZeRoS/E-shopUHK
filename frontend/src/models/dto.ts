/** Types of docs/api-contract.md. Money is a decimal string, timestamps are ISO 8601 UTC. */

export type Role = "ORDER_MANAGER" | "SKLADNIK" | "ADMIN";
export type PaymentMethod = "ONLINE" | "DOBIRKA";
export type CarrierCode = "PPL" | "ZASILKOVNA" | "DPD";
export type PackagingType = "ENVELOPE" | "BOX_S" | "BOX_M" | "BOX_L";
export type ContactChannel = "PHONE" | "EMAIL";
export type LabelState = "NOT_PACKED" | "WAITING_FOR_LABEL" | "PRINTING" | "PRINTED" | "PRINT_FAILED";
export type ExceptionStatus = "OTEVRENA" | "V_RESENI" | "SCHVALENA" | "ZAMITNUTA";
export type ExceptionType = "RIZIKO" | "PLATBA_NESOULAD" | "CHYBI_ZBOZI" | "INTEGRACE";

export const ORDER_STATUSES = [
  "NOVA",
  "REZERVOVANA",
  "CEKA_NA_PLATBU",
  "HODNOCENA",
  "CEKA_NA_OVERENI_COD",
  "VYJIMKA",
  "SCHVALENA_K_PRIPRAVE",
  "V_PRIPRAVE",
  "VYCHYSTANO",
  "PRIPRAVENA",
  "PREDANA_DOPRAVCI",
  "DORUCENA",
  "VRACENA",
  "NEDORUCENA",
  "ZRUSENA",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CARRIERS: readonly CarrierCode[] = ["PPL", "ZASILKOVNA", "DPD"];
export const PACKAGING_TYPES: readonly PackagingType[] = ["ENVELOPE", "BOX_S", "BOX_M", "BOX_L"];

export interface User {
  id: string;
  fullName: string;
  email: string;
  role: Role;
}

export interface Session {
  user: User;
  csrfToken: string;
}

export interface CodSummary {
  orderNumber: string;
  amount: string;
  expiresAt: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Address {
  street: string;
  city: string;
  postalCode: string;
  country: string;
}

export interface OrderRow {
  id: string;
  orderNumber: string;
  eshopOrderId: string;
  status: OrderStatus;
  cancelReason: string | null;
  paymentMethod: PaymentMethod;
  routingPath: string | null;
  totalAmount: string;
  carrierCode: CarrierCode;
  customerName: string;
  createdAt: string;
}

export interface OrderItem {
  id: string;
  sku: string;
  ean: string;
  name: string;
  location: string;
  quantity: number;
  unitPrice: string;
  scannedQuantity: number;
}

export interface Payment {
  id: string;
  paymentType: PaymentMethod;
  amount: string;
  status: string;
  externalId: string;
  receivedAt: string;
}

export interface AppliedRule {
  code: string;
  description: string;
  points: number;
}

export interface Risk {
  score: number;
  routingPath: string;
  rulesVersion: number;
  appliedRules: AppliedRule[];
}

export interface ShipmentSummary {
  carrierCode: CarrierCode;
  trackingNumber: string | null;
  status: string;
  labelPrinted: boolean;
  handedOverAt: string | null;
  deliveredAt: string | null;
}

export interface NotificationEntry {
  id: string;
  channel: string;
  templateCode: string;
  recipient: string;
  status: string;
  errorDetail: string | null;
  sentAt: string;
}

export interface HistoryEntry {
  occurredAt: string;
  action: string;
  oldStatus: string | null;
  newStatus: string | null;
  actor: string;
}

export interface OrderDetail extends OrderRow {
  isLimitedDrop: boolean;
  customer: { firstName: string; lastName: string; email: string; phone: string };
  shippingAddress: Address;
  billingAddress: Address;
  items: OrderItem[];
  payments: Payment[];
  risk: Risk | null;
  shipment: ShipmentSummary | null;
  invoiceNumber: string | null;
  notifications: NotificationEntry[];
  history: HistoryEntry[];
}

export interface OrderQuery {
  status?: string;
  paymentMethod?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page: number;
}

export interface ExceptionRow {
  id: string;
  orderId: string;
  orderNumber: string;
  totalAmount: string;
  riskScore: number | null;
  exceptionType: ExceptionType;
  status: ExceptionStatus;
  assigneeId: string | null;
  assigneeName: string | null;
  createdAt: string;
  slaDueAt: string;
  slaBreached: boolean;
  version: number;
}

export interface ContactEntry {
  channel: string;
  outcome: string;
  note: string;
  timestamp: string;
  author: string;
}

export interface NewContact {
  channel: ContactChannel;
  outcome: string;
  note: string;
}

export interface ExceptionDetail extends ExceptionRow {
  rejectionReason: string | null;
  resolvedAt: string | null;
  contacts: ContactEntry[];
  integrationErrors: { jobType: string; lastError: string | null; attempts: number }[];
  order: OrderDetail;
  customerHistory: { completedOrders: number; unclaimedCod12m: number; isBlacklisted: boolean };
}

export interface Kpi {
  totalRouted: number;
  stpPercent: number;
  smsPercent: number;
  exceptionPercent: number;
  averageLeadTimeMinutes: number | null;
  handedOverCount: number;
  daily: { date: string; stp: number; sms: number; exception: number }[];
}

export interface PickingItem {
  id: string;
  sku: string;
  ean: string;
  name: string;
  location: string;
  quantity: number;
  scannedQuantity: number;
}

export interface PickingOrder {
  orderId: string;
  orderNumber: string;
  createdAt: string;
  isLimitedDrop: boolean;
  items: PickingItem[];
  waitingCount: number;
}

export interface PackingOrder {
  orderId: string;
  orderNumber: string;
  orderStatus: OrderStatus;
  carrierCode: CarrierCode;
  expectedWeightG: number;
  packagingType: PackagingType | null;
  weightG: number | null;
  trackingNumber: string | null;
  labelState: LabelState;
  items: { sku: string; name: string; quantity: number }[];
}

export interface PackRequest {
  packagingType: PackagingType;
  weightG: number;
  confirmDeviation: boolean;
}

export interface Parcel {
  orderId: string;
  orderNumber: string;
  trackingNumber: string;
  carrierCode: CarrierCode;
  weightG: number | null;
  codAmount: string | null;
}

export interface HandoverResult {
  protocolId: string;
  count: number;
}

export interface ReturnOrder {
  orderId: string;
  orderNumber: string;
  trackingNumber: string | null;
  orderStatus: OrderStatus;
  paymentMethod: PaymentMethod;
  needsManualIntake: boolean;
  items: { id: string; sku: string; ean: string; name: string; quantity: number }[];
}

export interface InspectedItem {
  itemId: string;
  undamaged: number;
  damaged: number;
}

export type JsonObject = Record<string, unknown>;

export interface RiskRule {
  code: string;
  description: string;
  points: number;
  isActive: boolean;
  parameter: JsonObject | null;
}

export interface RuleUpdate {
  points: number;
  isActive: boolean;
  parameter: JsonObject | null;
}

export interface Settings {
  thresholdSms: number;
  thresholdException: number;
  tm01Minutes: number;
  tm02Minutes: number;
  tm03WorkHours: number;
  /** 0 = Monday */
  workingHours: { days: number[]; start: string; end: string };
  blacklist: { emails: string[]; phones: string[] };
}

export interface Config {
  rulesVersion: number;
  rules: RiskRule[];
  settings: Settings;
}

export interface AuditRow {
  id: string;
  occurredAt: string;
  actorType: "USER" | "SYSTEM";
  actorName: string | null;
  entityName: string;
  entityId: string;
  action: string;
  oldValue: JsonObject | null;
  newValue: JsonObject | null;
  correlationId: string | null;
}

export interface AuditQuery {
  entityName?: string;
  search?: string;
  page: number;
}
