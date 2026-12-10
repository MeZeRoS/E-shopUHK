import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/models/apiClient";
import type { Kpi } from "../../src/models/dto";
import type { KpiModel } from "../../src/models/officeRepositories";
import { evenAxisMax, KpiPresenter } from "../../src/presenters/KpiPresenter";
import { defer } from "../support/fixtures";

const KPI: Kpi = {
  totalRouted: 100,
  stpPercent: 90,
  smsPercent: 7,
  exceptionPercent: 3,
  averageLeadTimeMinutes: 84.6,
  handedOverCount: 88,
  daily: [{ date: "2026-12-10", stp: 90, sms: 7, exception: 3 }],
};
/** 00:30 on 11 December in Prague. */
const clock = () => Date.parse("2026-12-10T23:30:00Z");

describe("KpiPresenter", () => {
  it("AC-36.1: shows 90 % / 7 % / 3 % and the average lead time of one day", async () => {
    const load = vi.fn<KpiModel["load"]>(() => Promise.resolve(KPI));
    const presenter = new KpiPresenter({ load }, clock);
    await presenter.selectPreset("today");
    expect(load).toHaveBeenLastCalledWith("2026-12-11", "2026-12-11");
    expect(presenter.getState().kpi).toMatchObject({
      stp: "90 %",
      sms: "7 %",
      exception: "3 %",
      leadTime: "1 h 25 min",
      stpOnTarget: true,
      leadTimeOnTarget: true,
      totalRouted: "100",
      days: [{ label: "10. 12.", total: 100 }],
    });
  });

  it("covers 7 and 30 days including today", async () => {
    const load = vi.fn<KpiModel["load"]>(() => Promise.resolve(KPI));
    const presenter = new KpiPresenter({ load }, clock);
    await presenter.load();
    await presenter.selectPreset("month");
    expect(load.mock.calls).toEqual([
      ["2026-12-05", "2026-12-11"],
      ["2026-11-12", "2026-12-11"],
    ]);
  });

  it("has no lead time before the first handover", async () => {
    const presenter = new KpiPresenter(
      { load: () => Promise.resolve({ ...KPI, averageLeadTimeMinutes: null, handedOverCount: 0 }) },
      clock,
    );
    await presenter.load();
    expect(presenter.getState().kpi).toMatchObject({ leadTime: null, leadTimeOnTarget: false });
  });

  it("does not leave figures of another period next to the chosen dates", async () => {
    const slow = defer<Kpi>();
    const load = vi.fn<KpiModel["load"]>().mockReturnValueOnce(slow.promise);
    load.mockRejectedValueOnce(new ApiError("network", 0));
    const presenter = new KpiPresenter({ load }, clock);
    const first = presenter.load();
    await presenter.selectPreset("today");
    slow.resolve(KPI);
    await first;
    expect(presenter.getState()).toMatchObject({ kpi: null, error: { key: "error.network" } });

    await presenter.setRange({ dateFrom: "2026-12-31" });
    expect(presenter.getState()).toMatchObject({ preset: null, dateError: { key: "common.dateRangeInvalid" } });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows the figures of the day under the pointer", async () => {
    const presenter = new KpiPresenter({ load: () => Promise.resolve(KPI) }, clock);
    await presenter.load();
    presenter.inspectDay("2026-12-10");
    expect(presenter.getState().activeDay).toMatchObject({ stp: 90, sms: 7, exception: 3 });
    presenter.inspectDay(null);
    expect(presenter.getState().activeDay).toBeNull();
  });

  it("gives the chart a round, even axis", () => {
    expect([0, 1, 3, 7, 11, 45, 100, 101].map(evenAxisMax)).toEqual([2, 2, 4, 10, 20, 60, 100, 200]);
  });
});
