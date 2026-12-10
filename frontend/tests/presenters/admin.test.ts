import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/models/apiClient";
import type { AuditQuery, AuditRow, Config, Page, RuleUpdate, Settings } from "../../src/models/dto";
import type { AuditModel, ConfigModel } from "../../src/models/officeRepositories";
import { AdminConfigPresenter } from "../../src/presenters/AdminConfigPresenter";
import { AuditPresenter, diffValues } from "../../src/presenters/AuditPresenter";
import { config, pageOf } from "../support/fixtures";

class FakeConfig implements ConfigModel {
  public stored = config();
  public failure: ApiError | null = null;

  public load(): Promise<Config> {
    return Promise.resolve(structuredClone(this.stored));
  }

  public saveRule(code: string, update: RuleUpdate): Promise<Config> {
    return this.save({ rules: this.stored.rules.map((rule) => (rule.code === code ? { ...rule, ...update } : rule)) });
  }

  public saveSettings(settings: Settings, rulesVersion: number): Promise<Config> {
    if (rulesVersion !== this.stored.rulesVersion) return Promise.reject(new ApiError("conflict", 409));
    return this.save({ settings });
  }

  private save(patch: Partial<Config>): Promise<Config> {
    if (this.failure) return Promise.reject(this.failure);
    this.stored = { ...this.stored, ...patch, rulesVersion: this.stored.rulesVersion + 1 };
    return this.load();
  }
}

async function open() {
  const model = new FakeConfig();
  const presenter = new AdminConfigPresenter(model);
  await presenter.load();
  const rule = (code: string) => presenter.getState().rules.find((item) => item.code === code);
  return { model, presenter, rule };
}

describe("AdminConfigPresenter", () => {
  it("AC-10.1: saves a changed exception threshold and keeps every other setting", async () => {
    const { model, presenter } = await open();
    presenter.setSettings({ thresholdException: "60" });
    expect(presenter.getState().settings?.dirty).toBe(true);
    await presenter.saveSettings();
    expect(model.stored.settings).toEqual({ ...config().settings, thresholdException: 60 });
    expect(presenter.getState()).toMatchObject({ rulesVersion: 4, settings: { dirty: false, saved: true } });
  });

  it("NFR-12: saves rule points, active flag and amounts typed in Czech notation", async () => {
    const { model, presenter, rule } = await open();
    expect(rule("R2a")?.draft.parameter).toEqual({ min: "2500,00", max: "5000,00" });
    presenter.setRule("R2a", { points: "18", isActive: false });
    presenter.setRuleParameter("R2a", "min", "3 000,5");
    await presenter.saveRule("R2a");
    expect(model.stored.rules[1]).toMatchObject({
      points: 18,
      isActive: false,
      parameter: { min: "3000.50", max: "5000.00" },
    });
  });

  it("keeps unsaved edits elsewhere when one section is saved", async () => {
    const { presenter, rule } = await open();
    presenter.setRule("R1", { points: "25" });
    presenter.setSettings({ tm01Minutes: "45" });
    presenter.setRule("R6", { points: "30" });
    await presenter.saveRule("R6");
    expect(rule("R6")).toMatchObject({ saved: true, dirty: false });
    expect(rule("R1")).toMatchObject({ dirty: true, draft: { points: "25" } });
    expect(presenter.getState().settings).toMatchObject({ dirty: true, draft: { tm01Minutes: "45" } });
  });

  it("saves the settings after a rule was saved on the same page", async () => {
    const { model, presenter } = await open();
    presenter.setRule("R1", { points: "25" });
    await presenter.saveRule("R1");
    presenter.setSettings({ tm01Minutes: "45" });
    await presenter.saveSettings();
    expect(model.stored.settings.tm01Minutes).toBe(45);
  });

  it("does not overwrite settings somebody else changed, even after saving a rule", async () => {
    const { model, presenter } = await open();
    const blacklist = { emails: ["zly@example.cz"], phones: [] };
    await model.saveSettings({ ...model.stored.settings, blacklist }, model.stored.rulesVersion);
    presenter.setRule("R1", { points: "25" });
    await presenter.saveRule("R1");
    presenter.setSettings({ tm01Minutes: "45" });
    await presenter.saveSettings();
    expect(presenter.getState().settings).toMatchObject({ error: { key: "config.conflict" }, draft: { tm01Minutes: "45" } });
    expect(model.stored.settings.blacklist).toEqual(blacklist);
  });

  it("cleans up the disposable domains and names a wrong one", async () => {
    const { model, presenter, rule } = await open();
    presenter.setRuleParameter("R6", "domains", "tempmail.com\n\n @Yopmail.com \ntempmail.com");
    await presenter.saveRule("R6");
    expect(model.stored.rules[2]?.parameter).toEqual({ domains: ["tempmail.com", "yopmail.com"] });

    presenter.setRuleParameter("R6", "domains", "not a domain");
    await presenter.saveRule("R6");
    expect(rule("R6")?.errors.domains).toEqual({ key: "config.invalidDomain", params: { value: "not a domain" } });
  });

  it("refuses values that make no sense before they reach the server", async () => {
    const { model, presenter, rule } = await open();
    presenter.setRule("R1", { points: "101" });
    await presenter.saveRule("R1");
    expect(rule("R1")?.errors).toHaveProperty("points");

    presenter.setRuleParameter("R2a", "max", "100");
    await presenter.saveRule("R2a");
    expect(rule("R2a")?.errors.max).toEqual({ key: "config.maxBelowMin" });

    presenter.setSettings({ thresholdSms: "70", tm02Minutes: "0", start: "17:00", end: "08:00", phones: "777123456" });
    for (const day of [0, 1, 2, 3, 4]) presenter.toggleDay(day);
    await presenter.saveSettings();
    expect(Object.keys(presenter.getState().settings?.errors ?? {}).sort()).toEqual(
      ["days", "end", "phones", "thresholdException", "tm02Minutes"].sort(),
    );
    expect(model.stored.rulesVersion).toBe(3);
  });

  it("marks the fields the server refused and keeps the edits", async () => {
    const { model, presenter } = await open();
    model.failure = new ApiError("validation_failed", 422, [{ field: "blacklist.emails.0", message: "x" }]);
    presenter.setSettings({ emails: "a@b.cz" });
    await presenter.saveSettings();
    expect(presenter.getState().settings).toMatchObject({
      saving: false,
      draft: { emails: "a@b.cz" },
      errors: { emails: { key: "config.rejected" } },
      error: { key: "error.validation_failed" },
    });
  });
});

describe("AuditPresenter", () => {
  const row = (patch: Partial<AuditRow>): AuditRow => ({
    id: "1",
    occurredAt: "2026-12-10T10:00:00Z",
    actorType: "USER",
    actorName: "Olga Malá",
    entityName: "Order",
    entityId: "o-1",
    action: "STATUS_CHANGE",
    oldValue: null,
    newValue: null,
    correlationId: null,
    ...patch,
  });

  class FakeAudit implements AuditModel {
    public queries: AuditQuery[] = [];

    public list(query: AuditQuery): Promise<Page<AuditRow>> {
      this.queries.push(query);
      return Promise.resolve(
        pageOf([row({ id: "1", actorType: "SYSTEM", actorName: null }), row({ id: "2" })], { page: query.page }),
      );
    }
  }

  it("AC-34.1: keeps the server's order and names the actor", async () => {
    const presenter = new AuditPresenter(new FakeAudit(), "2026-000001");
    await presenter.load();
    expect(presenter.getState().rows.map((item) => [item.id, item.actorName])).toEqual([
      ["1", null],
      ["2", "Olga Malá"],
    ]);
    expect(presenter.getState().oldestFirst).toBe(true);
  });

  it("filters by entity and search and starts again from the first page", async () => {
    const model = new FakeAudit();
    const presenter = new AuditPresenter(model);
    await presenter.goToPage(3);
    await presenter.setEntityName("RiskRule");
    presenter.setSearch(" R1 ");
    await presenter.applySearch();
    expect(model.queries).toEqual([
      { page: 3 },
      { page: 1, entityName: "RiskRule" },
      { page: 1, entityName: "RiskRule", search: "R1" },
    ]);
  });

  it("AC-10.1: shows the old and the new value of what changed, and nothing else", () => {
    expect(diffValues({ points: 20, is_active: true }, { points: 25, is_active: true, parameter: { min: "1" } })).toEqual([
      { key: "points", before: "20", after: "25" },
      { key: "parameter", before: null, after: '{"min":"1"}' },
    ]);
    expect(diffValues(null, null)).toEqual([]);
  });
});
