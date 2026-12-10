import type { Message } from "../i18n";
import type { Kpi } from "../models/dto";
import type { KpiModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";
import { addDays, type Clock, formatDay, formatDuration, formatInteger, formatPercent, pragueDay } from "./formatting";

export type KpiPreset = "today" | "week" | "month";
const PRESET_DAYS: Record<KpiPreset, number> = { today: 1, week: 7, month: 30 };

/** Goals of CLAUDE.md 2.2: 90 % straight-through and 1.45 h. */
const TARGET_STP_PERCENT = 90;
const TARGET_LEAD_TIME_MINUTES = 87;

export interface KpiDay {
  date: string;
  label: string;
  stp: number;
  sms: number;
  exception: number;
  total: number;
}

export interface KpiViewModel {
  totalRouted: string;
  isEmpty: boolean;
  stp: string;
  sms: string;
  exception: string;
  shares: { stp: number; sms: number; exception: number };
  stpOnTarget: boolean;
  stpTarget: string;
  leadTime: string | null;
  leadTimeOnTarget: boolean;
  leadTimeTarget: string;
  handedOver: string;
  days: KpiDay[];
  /** Top of the chart's axis: an even number, so its middle is a whole order. */
  axisMax: number;
}

export interface KpiState {
  loading: boolean;
  dateFrom: string;
  dateTo: string;
  preset: KpiPreset | null;
  dateError: Message | null;
  kpi: KpiViewModel | null;
  /** The day whose figures the chart legend shows. */
  activeDay: KpiDay | null;
  error: Message | null;
}

export class KpiPresenter extends BasePresenter<KpiState> {
  private readonly gate = new RequestGate();

  public constructor(
    private readonly model: KpiModel,
    private readonly clock: Clock = Date.now,
  ) {
    super({ loading: true, ...rangeOf("week", clock), preset: "week", dateError: null, kpi: null, activeDay: null, error: null });
  }

  public async load(): Promise<void> {
    const { dateFrom, dateTo } = this.getState();
    if (dateFrom === "" || dateTo === "" || dateFrom > dateTo) {
      this.gate.close();
      this.setState({ loading: false, dateError: { key: "common.dateRangeInvalid" } });
      return;
    }
    const isCurrent = this.gate.open();
    this.setState({ loading: true, dateError: null, error: null });
    try {
      const kpi = await this.model.load(dateFrom, dateTo);
      if (isCurrent()) this.setState({ loading: false, kpi: present(kpi), activeDay: null });
    } catch (error) {
      // Figures of another period must not stay next to the new dates.
      if (isCurrent()) this.setState({ loading: false, kpi: null, activeDay: null, error: toErrorMessage(error) });
    }
  }

  public stop(): void {
    this.gate.close();
  }

  public async selectPreset(preset: KpiPreset): Promise<void> {
    this.setState({ ...rangeOf(preset, this.clock), preset });
    await this.load();
  }

  public inspectDay(date: string | null): void {
    this.setState({ activeDay: this.getState().kpi?.days.find((day) => day.date === date) ?? null });
  }

  public async setRange(patch: { dateFrom?: string; dateTo?: string }): Promise<void> {
    this.setState({ ...patch, preset: null });
    await this.load();
  }
}

function rangeOf(preset: KpiPreset, clock: Clock): { dateFrom: string; dateTo: string } {
  const dateTo = pragueDay(clock());
  return { dateFrom: addDays(dateTo, 1 - PRESET_DAYS[preset]), dateTo };
}

function present(kpi: Kpi): KpiViewModel {
  const days = kpi.daily.map((day) => ({
    ...day,
    label: formatDay(day.date),
    total: day.stp + day.sms + day.exception,
  }));
  const leadTime = kpi.averageLeadTimeMinutes;
  return {
    totalRouted: formatInteger(kpi.totalRouted),
    isEmpty: kpi.totalRouted === 0,
    stp: formatPercent(kpi.stpPercent),
    sms: formatPercent(kpi.smsPercent),
    exception: formatPercent(kpi.exceptionPercent),
    shares: { stp: kpi.stpPercent, sms: kpi.smsPercent, exception: kpi.exceptionPercent },
    stpOnTarget: kpi.stpPercent >= TARGET_STP_PERCENT,
    stpTarget: formatPercent(TARGET_STP_PERCENT),
    leadTime: leadTime === null ? null : formatDuration(leadTime),
    leadTimeOnTarget: leadTime !== null && leadTime <= TARGET_LEAD_TIME_MINUTES,
    leadTimeTarget: formatDuration(TARGET_LEAD_TIME_MINUTES),
    handedOver: formatInteger(kpi.handedOverCount),
    days,
    axisMax: evenAxisMax(Math.max(0, ...days.map((day) => day.total))),
  };
}

export function evenAxisMax(value: number): number {
  for (let scale = 1; ; scale *= 10) {
    const step = [2, 4, 6, 10].find((candidate) => candidate * scale >= value);
    if (step !== undefined) return step * scale;
  }
}
