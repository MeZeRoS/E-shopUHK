import { expect, type Page, test } from "@playwright/test";
import { MUG, Outside, scan, signIn, TEE } from "./support";

/** Only `page.keyboard` drives these screens: they must work without a mouse (NFR-09). */

let outside: Outside;
test.beforeAll(async () => {
  outside = await Outside.open();
});
test.afterAll(() => outside.close());

const banner = (page: Page, kind: "error" | "success" | "info") =>
  page.locator(`[data-testid="terminal-banner"][data-kind="${kind}"]`);

async function openScreen(page: Page, digit: 2 | 3 | 4, title: string): Promise<void> {
  await page.keyboard.press(`Alt+Digit${digit}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
}

test("UC-02, UC-03: an order is picked and packed with a scanner and keyboard", async ({ page }) => {
  await outside.clearPickingQueue();
  const order = await outside.order({
    items: [
      { sku: MUG.sku, quantity: 2, unitPrice: "249.00" },
      { sku: TEE.sku, quantity: 1, unitPrice: "590.00" },
    ],
  });
  await signIn(page, "sklad");
  await expect(page.getByTestId("picking-order")).toHaveText(order.number);
  await expect(page.getByTestId("location")).toHaveText([TEE.location, MUG.location]);
  const mugs = page.locator(`[data-sku="${MUG.sku}"]`).getByTestId("count");

  await scan(page, "8590000000022");
  await expect(banner(page, "error")).toContainText("Nesprávné zboží");
  await expect(mugs).toHaveText(/0\s*\/\s*2/);

  const started = Date.now();
  await scan(page, MUG.ean);
  await expect(mugs).toHaveText(/1\s*\/\s*2/, { timeout: 500 });
  expect(Date.now() - started).toBeLessThan(500);
  await scan(page, MUG.ean);
  await expect(mugs).toHaveText(/2\s*\/\s*2/);
  await scan(page, MUG.ean);
  await expect(banner(page, "error")).toContainText("Překročené množství");
  await expect(mugs).toHaveText(/2\s*\/\s*2/);

  await scan(page, TEE.ean);
  await expect(page.locator('[data-testid="picking-item"][data-done="true"]')).toHaveCount(2);
  await page.keyboard.press("Enter");
  await outside.expectStatus(order.id, "VYCHYSTANO");

  await openScreen(page, 2, "Balení");
  await scan(page, order.number);
  await expect(page.getByTestId("expected-weight")).toHaveText(/880\sg/);
  await expect(page.getByLabel("Hmotnost balíku (g)")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("1144", { delay: 60 });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog")).toContainText(/30\s%/);
  expect((await outside.detail(order.id)).shipment?.status).toBe("OBJEDNANA");

  await page.keyboard.press("F9");
  await expect(page.getByTestId("label-state")).toHaveAttribute("data-state", "PRINTED");
  await outside.expectStatus(order.id, "PRIPRAVENA");
  await page.keyboard.press("F4");
  await expect(banner(page, "info").or(banner(page, "success"))).toBeVisible();
  const tracking = () => outside.detail(order.id).then((d) => d.notifications.filter((n) => n.templateCode === "SHIPMENT_TRACKING"));
  await expect.poll(async () => (await tracking()).length).toBe(1);
});

test("FR-37: a missing item leaves picking and reaches the order manager", async ({ page }) => {
  await outside.clearPickingQueue();
  const order = await outside.order();
  await signIn(page, "sklad");
  await expect(page.getByTestId("picking-order")).toHaveText(order.number);
  await page.keyboard.press("F8");
  await expect(page.getByRole("alertdialog")).toContainText("Nahlásit chybějící zboží?");
  await page.keyboard.press("F9");
  await expect(page.getByTestId("picking-order")).toBeHidden();
  await outside.expectStatus(order.id, "VYJIMKA");
});

test("UC-04: parcels are handed over and the protocol is a PDF", async ({ page }) => {
  const [first, second, foreign] = [
    await outside.order({ carrierCode: "ZASILKOVNA" }),
    await outside.order({ carrierCode: "ZASILKOVNA" }),
    await outside.order({ carrierCode: "DPD" }),
  ];
  const tracking = await outside.prepare(first);
  const leftBehind = await outside.prepare(second);
  const foreignTracking = await outside.prepare(foreign);

  await signIn(page, "sklad");
  await openScreen(page, 3, "Předání dopravci");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "Zásilkovna" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("parcel")).toHaveCount(2);

  await scan(page, foreignTracking);
  await expect(banner(page, "error")).toContainText("Nesprávný dopravce");
  await scan(page, tracking);
  await expect(page.getByTestId("handover-progress")).toHaveText("Naloženo 1 z 2");

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("unscanned")).toHaveText(leftBehind);
  await page.keyboard.press("F9");
  const link = page.getByRole("link", { name: "Otevřít předávací protokol (PDF)" });
  await expect(link).toBeFocused();
  await outside.expectStatus(first.id, "PREDANA_DOPRAVCI");
  await outside.expectStatus(second.id, "PRIPRAVENA");

  const pdf = await page.request.get((await link.getAttribute("href")) ?? "");
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
});

test("UC-05: a returned parcel is inspected and closed", async ({ page }) => {
  const order = await outside.order({ items: [{ sku: TEE.sku, quantity: 2, unitPrice: "590.00" }] });
  const tracking = await outside.handOver(order);
  await outside.carrierReports("RETURNED", order.id);

  await signIn(page, "sklad");
  await openScreen(page, 4, "Vratky");
  await expect(page.locator(`[data-testid="return-row"][data-order="${order.number}"]`)).toBeVisible();
  await scan(page, tracking);
  await expect(page.getByTestId("return-item")).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("damaged")).toHaveText("1");
  await expect(page.getByTestId("undamaged")).toHaveText("1");
  await page.keyboard.press("Enter");
  await expect(banner(page, "success")).toContainText(order.number);
  await outside.expectStatus(order.id, "NEDORUCENA");
});

test("UC-05 alt 2a: a parcel that arrives before the carrier's report is taken in by hand", async ({ page }) => {
  const order = await outside.order();
  const tracking = await outside.handOver(order);
  await signIn(page, "sklad");
  await openScreen(page, 4, "Vratky");
  await scan(page, tracking);
  await expect(page.getByRole("alertdialog")).toContainText(order.number);
  await page.keyboard.press("F9");
  await outside.expectStatus(order.id, "VRACENA");
  await expect(page.getByTestId("return-item")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await outside.expectStatus(order.id, "NEDORUCENA");
});

test("FR-30: a delivered order has an invoice the office can open", async ({ page }) => {
  const order = await outside.order();
  await outside.handOver(order);
  await outside.carrierReports("DELIVERED", order.id);
  await signIn(page, "manager");
  await page.goto(`/orders/${order.id}`);
  await expect(page.getByTestId("order-status")).toHaveText("Doručená");
  const invoice = page.getByRole("link", { name: /FV\d{9}/ });
  const pdf = await page.request.get((await invoice.getAttribute("href")) ?? "");
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
});

test("NFR-09: no text on the warehouse screens is smaller than 16 px", async ({ page }) => {
  await outside.order();
  await outside.prepare(await outside.order());
  await signIn(page, "sklad");
  for (const screen of ["picking", "packing", "handover", "returns"]) {
    await page.goto(`/warehouse/${screen}`);
    await expect(page.getByTestId("terminal")).toBeVisible();
    if (screen === "handover") {
      await page.keyboard.press("ArrowDown");
      await expect(page.getByTestId("parcel").first()).toBeVisible();
    }
    const small = await page.getByTestId("terminal").evaluate((terminal) =>
      [...terminal.querySelectorAll<HTMLElement>("*")]
        .filter((element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()))
        .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 16)
        .map((element) => `${element.tagName} ${element.textContent}`),
    );
    expect(small, screen).toEqual([]);
  }
});
