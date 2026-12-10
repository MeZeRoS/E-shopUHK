import { expect, test } from "@playwright/test";
import { Outside, signIn, TEE } from "./support";

let outside: Outside;
test.beforeAll(async () => {
  outside = await Outside.open();
});
test.afterAll(() => outside.close());

test("UC-01: a manager reviews a risky order, logs a contact and approves it", async ({ page }) => {
  const order = await outside.riskyOrder();
  await signIn(page, "manager");

  await page.getByRole("button", { name: `Převzít výjimku objednávky ${order.number}` }).click();
  await expect(page.getByRole("heading", { name: `Výjimka objednávky ${order.number}` })).toBeVisible();
  await expect(page.getByTestId("assignee")).toHaveText("Ondřej Manažer");
  await expect(page.getByTestId("risk-score")).toHaveText("95");
  await expect(page.getByTestId("risk-total")).toHaveText("95");
  const rules = await page.getByTestId("risk-rule").evaluateAll((rows) => rows.map((row) => row.dataset.rule));
  expect(rules).toEqual(["R1", "R2b", "R3", "R5", "R6"]);
  await expect(page.getByTestId("completed-orders")).toHaveText("0");

  await page.getByLabel("Poznámka").fill("Zákaznice objednávku potvrdila");
  await page.getByRole("button", { name: "Zapsat kontakt" }).click();
  await expect(page.getByTestId("contact")).toContainText("Zákaznice objednávku potvrdila");
  await expect(page.getByTestId("contact")).toContainText("Ondřej Manažer");

  await page.getByRole("button", { name: "Schválit objednávku" }).click();
  await expect(page.getByTestId("exception-status")).toHaveText("Schválená");
  await outside.expectStatus(order.id, "V_PRIPRAVE");
});

test("UC-01: rejecting needs a reason, cancels the order and refunds the payment", async ({ page }) => {
  const order = await outside.order({
    paymentMethod: "ONLINE",
    items: [{ sku: TEE.sku, quantity: 1, unitPrice: "890.00" }],
  });
  await outside.pay(order.id, "500.00");
  await signIn(page, "manager");
  const row = page.getByTestId("exception-row").filter({ hasText: order.number });
  await expect(row).toContainText("Nesoulad platby");
  await row.getByRole("button", { name: /Převzít/ }).click();

  await page.getByRole("button", { name: "Zamítnout objednávku" }).click();
  const reason = page.getByLabel("Důvod zamítnutí");
  await expect(reason).toHaveAttribute("aria-invalid", "true");
  await expect(reason).toBeFocused();
  expect((await outside.detail(order.id)).status).toBe("VYJIMKA");

  await reason.fill("Částka nesouhlasí");
  await page.getByRole("button", { name: "Zamítnout objednávku" }).click();
  await expect(page.getByTestId("exception-status")).toHaveText("Zamítnutá");
  const detail = await outside.detail(order.id);
  expect(detail).toMatchObject({ status: "ZRUSENA", cancelReason: "ZAMITNUTO_OM" });
  await expect.poll(async () => (await outside.detail(order.id)).payments[0]?.status).toBe("REFUNDOVANA");
});

test("UC-01: a claimed exception is read-only for another manager", async ({ browser, page }) => {
  const order = await outside.riskyOrder();
  await signIn(page, "manager");
  await page.getByRole("button", { name: `Převzít výjimku objednávky ${order.number}` }).click();
  await expect(page.getByTestId("assignee")).toBeVisible();

  const other = await browser.newPage();
  await signIn(other, "manager2");
  await other.goto(page.url());
  await expect(other.getByTestId("assignee")).toHaveText("Ondřej Manažer");
  await expect(other.getByTestId("read-only")).toBeVisible();
  await expect(other.getByRole("button", { name: "Schválit objednávku" })).toBeHidden();
  await other.close();
});

test("FR-35, FR-36: orders can be filtered and the KPI page shows the split", async ({ page }) => {
  const order = await outside.riskyOrder();
  await signIn(page, "manager");
  await page.goto("/orders");
  await page.getByLabel("Stav").selectOption("VYJIMKA");
  await page.getByRole("button", { name: "Hledat" }).click();
  await expect(page).toHaveURL(/status=VYJIMKA/);
  await expect(page.getByTestId("order-row").filter({ hasText: order.number })).toBeVisible();
  await expect(page.locator('[data-testid="order-row"]:not([data-status="VYJIMKA"])')).toHaveCount(0);

  await page.goto("/kpi");
  await expect(page.getByTestId("kpi-stp")).toContainText("%");
  await expect(page.getByTestId("kpi-exception")).toContainText("%");
});

test("FR-13: the customer confirms a COD order once", async ({ page }) => {
  const order = await outside.order({ items: [{ sku: "MERCH-HOODIE-GRY-XL", quantity: 2, unitPrice: "1600.00" }] });
  await outside.expectStatus(order.id, "CEKA_NA_OVERENI_COD");
  const link = await outside.codLink(order.number);

  await page.goto(link);
  await expect(page.getByText(order.number)).toBeVisible();
  await expect(page.getByText(/3\s200,00\sKč/)).toBeVisible();
  expect((await outside.detail(order.id)).status).toBe("CEKA_NA_OVERENI_COD");

  await page.getByRole("button", { name: "Potvrdit objednávku" }).click();
  await expect(page.getByRole("heading", { name: "Děkujeme, vaše objednávka byla potvrzena" })).toBeVisible();
  await outside.expectStatus(order.id, "V_PRIPRAVE");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Odkaz již neplatí" })).toBeVisible();
});

test("FR-10, FR-34: an administrator changes a threshold and sees it in the audit log", async ({ page }) => {
  const before = await outside.riskyOrder();
  await signIn(page, "admin");
  const threshold = page.getByLabel("Ruční posouzení od skóre");
  await expect(threshold).toHaveValue("70");
  await threshold.fill("96");
  await page.getByRole("button", { name: "Uložit nastavení" }).click();
  await expect(page.getByTestId("rules-version")).toContainText("2");
  try {
    const after = await outside.riskyOrder();
    expect((await outside.detail(before.id)).risk?.routingPath).toBe("VYJIMKA");
    expect((await outside.detail(after.id)).risk?.routingPath).toBe("SMS");
  } finally {
    await threshold.fill("70");
    await page.getByRole("button", { name: "Uložit nastavení" }).click();
    await expect(page.getByTestId("rules-version")).toContainText("3");
  }

  await page.goto("/admin/audit");
  await expect(page.getByTestId("audit-row").filter({ hasText: "96" }).first()).toContainText("Alena Adminová");
  await page.goto(`/admin/audit?search=${before.number}`);
  await expect(page.getByTestId("audit-row").first()).toHaveAttribute("data-action", "CREATED");
  await expect(page.getByRole("button", { name: /smazat|upravit/i })).toHaveCount(0);
});

test("NFR-07: a warehouse worker cannot open office screens", async ({ page }) => {
  await signIn(page, "sklad");
  await expect(page).toHaveURL(/\/warehouse\/picking/);
  for (const path of ["/exceptions", "/orders", "/admin/config"]) {
    await page.goto(path);
    await expect(page.getByTestId("exception-row").or(page.getByTestId("order-row")).or(page.getByTestId("settings"))).toHaveCount(0);
  }
  expect((await page.request.get("/api/exceptions")).status()).toBe(403);
});
