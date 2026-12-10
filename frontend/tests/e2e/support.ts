import { createHmac, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type APIRequestContext, type APIResponse, expect, type Page, request } from "@playwright/test";
import type { CarrierCode, OrderDetail, OrderRow, PackingOrder, PaymentMethod, PickingOrder, Session } from "../../src/models/dto";

const API = "http://127.0.0.1:8001";
/** The accounts and password come from backend/scripts/seed_dev_data.py, the secrets from e2e_server.py. */
const PASSWORD = "OrderHub-demo-2026";
const API_KEY = "e2e-eshop-key";
const SECRETS = { payment: "e2e-payment-secret", carrier: "e2e-carrier-secret" };
const MESSAGES = join(import.meta.dirname, "../../../backend/var/e2e/messages");

export type Account = "admin" | "manager" | "manager2" | "sklad";

export const TEE = { sku: "MERCH-TEE-WHT-S", ean: "8590000000015", location: "A-01-01", weightG: 180 };
export const MUG = { sku: "MERCH-MUG-LOGO", ean: "8590000000275", location: "D-01-02", weightG: 350 };

export interface NewOrder {
  items?: { sku: string; quantity: number; unitPrice: string }[];
  paymentMethod?: PaymentMethod;
  carrierCode?: CarrierCode;
  emailDomain?: string;
  billingCity?: string;
}

async function ok<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.url()} answered ${response.status()}: ${await response.text()}`).toBe(true);
  return (response.status() === 204 ? null : await response.json()) as T;
}

/** Plays the outside world: the e-shop, the payment gateway and the carrier. */
export class Outside {
  private constructor(
    private readonly http: APIRequestContext,
    private readonly office: Staff,
    private readonly warehouse: Staff,
  ) {}

  public static async open(): Promise<Outside> {
    const http = await request.newContext({ baseURL: API });
    return new Outside(http, await Staff.signIn("manager"), await Staff.signIn("sklad"));
  }

  public async close(): Promise<void> {
    await Promise.all([this.http.dispose(), this.office.dispose(), this.warehouse.dispose()]);
  }

  /** Sends an e-shop order. By default a small COD order of one T-shirt, which needs no approval. */
  public async order(options: NewOrder = {}): Promise<{ id: string; number: string }> {
    const address = { street: "Dlouhá 5", city: "Praha", postalCode: "11000", country: "CZ" };
    const response = await this.http.post("/api/orders", {
      headers: { "X-API-Key": API_KEY },
      data: {
        eshopOrderId: `E2E-${randomUUID()}`,
        paymentMethod: options.paymentMethod ?? "DOBIRKA",
        carrierCode: options.carrierCode ?? "PPL",
        customer: {
          email: `${randomUUID()}@${options.emailDomain ?? "example.cz"}`,
          phone: "+420777123456",
          firstName: "Eva",
          lastName: "Testová",
        },
        shippingAddress: address,
        billingAddress: { ...address, city: options.billingCity ?? address.city },
        items: options.items ?? [{ sku: TEE.sku, quantity: 1, unitPrice: "590.00" }],
      },
    });
    const created = await ok<{ orderId: string; orderNumber: string }>(response);
    return { id: created.orderId, number: created.orderNumber };
  }

  /** R1 20 + R2b 30 + R3 10 + R6 25 + R5 10 = 95 points. */
  public riskyOrder(): Promise<{ id: string; number: string }> {
    return this.order({
      items: [{ sku: "MERCH-HOODIE-BLK-M", quantity: 4, unitPrice: "1290.00" }],
      emailDomain: "tempmail.com",
      billingCity: "Brno",
    });
  }

  public pay(orderId: string, amount: string): Promise<void> {
    return this.webhook("payment", { externalId: randomUUID(), orderId, amount, status: "PAID" });
  }

  public async carrierReports(event: "DELIVERED" | "RETURNED", orderId: string): Promise<void> {
    const trackingNumber = await this.trackingNumber(orderId);
    await this.webhook("carrier", {
      externalEventId: randomUUID(),
      trackingNumber,
      event,
      occurredAt: new Date().toISOString(),
      collectedCodAmount: null,
    });
  }

  public detail(orderId: string): Promise<OrderDetail> {
    return this.office.get<OrderDetail>(`/api/orders/${orderId}`);
  }

  public async expectStatus(orderId: string, status: OrderRow["status"]): Promise<void> {
    await expect.poll(async () => (await this.detail(orderId)).status).toBe(status);
  }

  /** The worker books the carrier a moment after the order enters preparation. */
  public async trackingNumber(orderId: string): Promise<string> {
    let tracking: string | null | undefined;
    await expect.poll(async () => (tracking = (await this.detail(orderId)).shipment?.trackingNumber)).toBeTruthy();
    return tracking ?? "";
  }

  /** Picks whatever earlier tests left behind, so the next order is first in the queue. */
  public async clearPickingQueue(): Promise<void> {
    for (;;) {
      const next = await this.warehouse.get<PickingOrder | null>("/api/warehouse/picking/next");
      if (next === null) return;
      await this.pick(next.orderId);
    }
  }

  /** Scans everything through the API, for tests that start after picking. */
  public async pick(orderId: string): Promise<void> {
    for (const item of (await this.detail(orderId)).items) {
      for (let piece = 0; piece < item.quantity; piece += 1) {
        await this.warehouse.post<PickingOrder>(`/api/warehouse/picking/${orderId}/scan`, { ean: item.ean });
      }
    }
    await this.warehouse.post(`/api/warehouse/picking/${orderId}/complete`);
  }

  /** Picks and packs through the API and waits for the printed label. Returns the tracking number. */
  public async prepare(order: { id: string; number: string }): Promise<string> {
    await this.pick(order.id);
    const { expectedWeightG } = await this.warehouse.get<PackingOrder>(`/api/warehouse/packing/${order.number}`);
    await this.warehouse.post(`/api/warehouse/packing/${order.id}`, {
      packagingType: "BOX_S",
      weightG: expectedWeightG,
      confirmDeviation: false,
    });
    await this.expectStatus(order.id, "PRIPRAVENA");
    return this.trackingNumber(order.id);
  }

  /** Brings the order all the way to the carrier. */
  public async handOver(order: { id: string; number: string }, carrier: CarrierCode = "PPL"): Promise<string> {
    const tracking = await this.prepare(order);
    await this.warehouse.post(`/api/warehouse/handover/${carrier}/confirm`, { trackingNumbers: [tracking] });
    return tracking;
  }

  /** The confirmation link from the customer's SMS. */
  public async codLink(orderNumber: string): Promise<string> {
    let link: string | undefined;
    await expect
      .poll(() => {
        const texts = messages("-sms.txt").filter((text) => text.includes(orderNumber));
        link = texts.map((text) => /\/cod\/confirm\/\S+/.exec(text)?.[0]).find(Boolean);
        return link;
      })
      .toBeTruthy();
    return link ?? "";
  }

  private async webhook(source: keyof typeof SECRETS, payload: object): Promise<void> {
    const body = JSON.stringify(payload);
    const signature = createHmac("sha256", SECRETS[source]).update(body).digest("hex");
    const response = await this.http.post(`/api/webhooks/${source}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature": `sha256=${signature}`,
        "X-Timestamp": String(Math.floor(Date.now() / 1000)),
      },
      data: Buffer.from(body),
    });
    expect(await ok<{ processed: boolean }>(response)).toMatchObject({ processed: true });
  }
}

function messages(suffix: string): string[] {
  try {
    return readdirSync(MESSAGES)
      .filter((name) => name.endsWith(suffix))
      .map((name) => readFileSync(join(MESSAGES, name), "utf-8"));
  } catch {
    return []; // nothing has been sent yet
  }
}

/** A signed-in user without a browser. */
class Staff {
  private constructor(
    private readonly http: APIRequestContext,
    private readonly csrfToken: string,
  ) {}

  public static async signIn(account: Account): Promise<Staff> {
    const http = await request.newContext({ baseURL: API });
    const data = { email: `${account}@orderhub.example`, password: PASSWORD };
    const session = await ok<Session>(await http.post("/api/auth/login", { data }));
    return new Staff(http, session.csrfToken);
  }

  public dispose(): Promise<void> {
    return this.http.dispose();
  }

  public async get<T>(path: string): Promise<T> {
    return ok<T>(await this.http.get(path));
  }

  public async post<T>(path: string, data?: object): Promise<T> {
    return ok<T>(await this.http.post(path, { data, headers: { "X-CSRF-Token": this.csrfToken } }));
  }
}

/** Signs in with the keyboard only. */
export async function signIn(page: Page, account: Account): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("E-mail").focus();
  await page.keyboard.type(`${account}@orderhub.example`);
  await page.keyboard.press("Tab");
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Přihlášení" })).toBeHidden();
}

/** Types as fast as a barcode scanner and ends with Enter. */
export async function scan(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await page.keyboard.press("Enter");
}
