import type { AudioFeedbackPort } from "../../src/models/audioFeedback";
import type {
  Address,
  Config,
  ExceptionDetail,
  ExceptionRow,
  OrderDetail,
  OrderRow,
  Page,
  PickingItem,
  User,
} from "../../src/models/dto";

export const MANAGER: User = { id: "u-om", fullName: "Olga Malá", email: "om@example.cz", role: "ORDER_MANAGER" };
export const ADMIN: User = { id: "u-ad", fullName: "Adam Dvořák", email: "admin@example.cz", role: "ADMIN" };

export const EAN_A = "8594001000012";
export const EAN_B = "8594001000029";

export function pageOf<T>(items: T[], patch: Partial<Page<T>> = {}): Page<T> {
  return { items, total: items.length, page: 1, pageSize: 50, ...patch };
}

export const ADDRESS: Address = { street: "Dlouhá 1", city: "Praha", postalCode: "11000", country: "CZ" };

export function orderRow(patch: Partial<OrderRow> = {}): OrderRow {
  return {
    id: "o-1",
    orderNumber: "2026-000001",
    eshopOrderId: "ESHOP-1",
    status: "VYJIMKA",
    cancelReason: null,
    paymentMethod: "DOBIRKA",
    routingPath: "VYJIMKA",
    totalAmount: "1234.50",
    carrierCode: "PPL",
    customerName: "Jan Novák",
    createdAt: "2026-12-10T08:00:00Z",
    ...patch,
  };
}

export function orderDetail(patch: Partial<OrderDetail> = {}): OrderDetail {
  return {
    ...orderRow(),
    isLimitedDrop: false,
    customer: { firstName: "Jan", lastName: "Novák", email: "jan@example.cz", phone: "+420777123456" },
    shippingAddress: ADDRESS,
    billingAddress: ADDRESS,
    items: [
      {
        id: "i-1",
        sku: "TEE-M",
        ean: EAN_A,
        name: "Tričko M",
        location: "A-01",
        quantity: 3,
        unitPrice: "411.50",
        scannedQuantity: 1,
      },
    ],
    payments: [],
    risk: null,
    shipment: null,
    invoiceNumber: null,
    notifications: [],
    history: [],
    ...patch,
  };
}

export function exceptionRow(patch: Partial<ExceptionRow> = {}): ExceptionRow {
  return {
    id: "e-1",
    orderId: "o-1",
    orderNumber: "2026-000001",
    totalAmount: "1234.50",
    riskScore: 80,
    exceptionType: "RIZIKO",
    status: "OTEVRENA",
    assigneeId: null,
    assigneeName: null,
    createdAt: "2026-12-10T08:00:00Z",
    slaDueAt: "2026-12-10T12:00:00Z",
    slaBreached: false,
    version: 1,
    ...patch,
  };
}

export function exceptionDetail(patch: Partial<ExceptionDetail> = {}): ExceptionDetail {
  return {
    ...exceptionRow(),
    rejectionReason: null,
    resolvedAt: null,
    contacts: [],
    integrationErrors: [],
    order: orderDetail(),
    customerHistory: { completedOrders: 0, unclaimedCod12m: 0, isBlacklisted: false },
    ...patch,
  };
}

export function pickingItem(patch: Partial<PickingItem> = {}): PickingItem {
  return {
    id: "a",
    sku: "TEE-M",
    ean: EAN_A,
    name: "Tričko M",
    location: "A-01",
    quantity: 2,
    scannedQuantity: 0,
    ...patch,
  };
}

export function config(): Config {
  return {
    rulesVersion: 3,
    rules: [
      { code: "R1", description: "Nový zákazník", points: 20, isActive: true, parameter: null },
      {
        code: "R2a",
        description: "Vyšší částka",
        points: 15,
        isActive: true,
        parameter: { min: "2500.00", max: "5000.00" },
      },
      {
        code: "R6",
        description: "Jednorázový e-mail",
        points: 25,
        isActive: true,
        parameter: { domains: ["tempmail.com", "mailinator.com"] },
      },
    ],
    settings: {
      thresholdSms: 40,
      thresholdException: 70,
      tm01Minutes: 30,
      tm02Minutes: 120,
      tm03WorkHours: 4,
      workingHours: { days: [0, 1, 2, 3, 4], start: "08:00", end: "17:00" },
      blacklist: { emails: [], phones: [] },
    },
  };
}

/** Remembers the sounds instead of playing them. */
export class RecordingAudio implements AudioFeedbackPort {
  public readonly played: ("success" | "error")[] = [];

  public success(): void {
    this.played.push("success");
  }

  public error(): void {
    this.played.push("error");
  }
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

export function defer<T>(): Deferred<T> {
  let resolve: Deferred<T>["resolve"] = () => undefined;
  let reject: Deferred<T>["reject"] = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Lets every promise that can settle do so. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
}
