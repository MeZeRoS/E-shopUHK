import type { Message } from "../i18n";
import { ApiError } from "../models/apiClient";
import type { Config, JsonObject, RiskRule, Settings } from "../models/dto";
import type { ConfigModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";
import { parseMoneyInput } from "./formatting";

export type RuleField = "points" | "min" | "max" | "above" | "domains";
export type RuleErrors = Partial<Record<RuleField, Message>>;

export interface RuleDraft {
  points: string;
  isActive: boolean;
  /** Only the fields that the rule's parameter has. Domains are one per line. */
  parameter: Partial<Record<Exclude<RuleField, "points">, string>>;
}

export interface SectionStatus {
  dirty: boolean;
  saving: boolean;
  saved: boolean;
  error: Message | null;
}

export interface RuleState extends SectionStatus {
  code: string;
  description: string;
  draft: RuleDraft;
  errors: RuleErrors;
}

export interface SettingsDraft {
  thresholdSms: string;
  thresholdException: string;
  tm01Minutes: string;
  tm02Minutes: string;
  tm03WorkHours: string;
  days: number[];
  start: string;
  end: string;
  emails: string;
  phones: string;
}

export type SettingsErrors = Partial<Record<keyof SettingsDraft, Message>>;

export interface SettingsState extends SectionStatus {
  draft: SettingsDraft;
  errors: SettingsErrors;
}

export interface AdminConfigState {
  loading: boolean;
  rulesVersion: number;
  rules: RuleState[];
  settings: SettingsState | null;
  error: Message | null;
}

const IDLE: SectionStatus = { dirty: false, saving: false, saved: false, error: null };
const MONEY_FIELDS = ["min", "max", "above"] as const;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+[1-9][0-9]{7,14}$/;

/** Every rule and the settings are saved on their own. Saving one keeps the unsaved edits of the others. */
export class AdminConfigPresenter extends BasePresenter<AdminConfigState> {
  private readonly gate = new RequestGate();
  private config: Config | null = null;
  /** The version the settings form is based on. Saving a rule can reveal newer settings. */
  private settingsVersion = 0;

  public constructor(private readonly model: ConfigModel) {
    super({ loading: true, rulesVersion: 0, rules: [], settings: null, error: null });
  }

  public async load(): Promise<void> {
    const isCurrent = this.gate.open();
    this.setState({ loading: true, error: null });
    try {
      const config = await this.model.load();
      if (!isCurrent()) return;
      this.config = config;
      this.settingsVersion = config.rulesVersion;
      this.setState({
        loading: false,
        rulesVersion: config.rulesVersion,
        rules: config.rules.map(toRuleState),
        settings: { ...IDLE, draft: toSettingsDraft(config.settings), errors: {} },
      });
    } catch (error) {
      if (isCurrent()) this.setState({ loading: false, error: toErrorMessage(error) });
    }
  }

  public stop(): void {
    this.gate.close();
  }

  public setRule(code: string, patch: Partial<Omit<RuleDraft, "parameter">>): void {
    this.editRule(code, (draft) => ({ ...draft, ...patch }));
  }

  public setRuleParameter(code: string, field: Exclude<RuleField, "points">, value: string): void {
    this.editRule(code, (draft) => ({ ...draft, parameter: { ...draft.parameter, [field]: value } }));
  }

  public async saveRule(code: string): Promise<void> {
    const state = this.getState().rules.find((rule) => rule.code === code);
    const original = this.config?.rules.find((rule) => rule.code === code);
    if (!state || !original || state.saving) return;
    const { errors, parameter, points } = validateRule(state.draft, original);
    this.patchRule(code, { errors, error: null, saved: false });
    if (Object.keys(errors).length > 0) return;

    this.patchRule(code, { saving: true });
    try {
      const config = await this.model.saveRule(code, { points, isActive: state.draft.isActive, parameter });
      if (this.config && same(config.settings, this.config.settings)) this.settingsVersion = config.rulesVersion;
      this.config = { ...config, settings: this.config?.settings ?? config.settings };
      this.setState({ rulesVersion: config.rulesVersion });
      const saved = config.rules.find((rule) => rule.code === code);
      if (saved) this.patchRule(code, { ...toRuleState(saved), saved: true });
    } catch (error) {
      const fields = rejectedFields(error, ["points", "min", "max", "above", "domains"]);
      this.patchRule(code, { saving: false, errors: fields, error: toErrorMessage(error) });
    }
  }

  public setSettings(patch: Partial<SettingsDraft>): void {
    const { settings } = this.getState();
    if (!settings || !this.config || settings.saving) return;
    const draft = { ...settings.draft, ...patch };
    const errors = { ...settings.errors };
    for (const key of Object.keys(patch) as (keyof SettingsDraft)[]) delete errors[key];
    const dirty = !same(draft, toSettingsDraft(this.config.settings));
    this.setState({ settings: { ...settings, draft, errors, dirty, saved: false, error: null } });
  }

  public toggleDay(day: number): void {
    const days = this.getState().settings?.draft.days ?? [];
    this.setSettings({
      days: days.includes(day) ? days.filter((item) => item !== day) : [...days, day].sort((a, b) => a - b),
    });
  }

  public async saveSettings(): Promise<void> {
    const { settings } = this.getState();
    if (!settings || settings.saving) return;
    const { errors, value } = validateSettings(settings.draft);
    this.setState({ settings: { ...settings, errors, error: null, saved: false } });
    if (Object.keys(errors).length > 0) return;

    this.setState({ settings: { ...settings, errors, error: null, saved: false, saving: true } });
    try {
      const config = await this.model.saveSettings(value, this.settingsVersion);
      this.config = config;
      this.settingsVersion = config.rulesVersion;
      this.setState({
        rulesVersion: config.rulesVersion,
        settings: { ...IDLE, draft: toSettingsDraft(config.settings), errors: {}, saved: true },
      });
    } catch (error) {
      const keys = Object.keys(settings.draft) as (keyof SettingsDraft)[];
      this.setState({
        settings: { ...settings, saving: false, errors: rejectedFields(error, keys), error: toErrorMessage(error, { conflict: "config.conflict" }) },
      });
    }
  }

  private editRule(code: string, change: (draft: RuleDraft) => RuleDraft): void {
    const state = this.getState().rules.find((rule) => rule.code === code);
    const original = this.config?.rules.find((rule) => rule.code === code);
    if (!state || !original || state.saving) return;
    const draft = change(state.draft);
    const dirty = !same(draft, toRuleState(original).draft);
    this.patchRule(code, { draft, dirty, saved: false, errors: {}, error: null });
  }

  private patchRule(code: string, patch: Partial<RuleState>): void {
    this.setState({
      rules: this.getState().rules.map((rule) => (rule.code === code ? { ...rule, ...patch } : rule)),
    });
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function toRuleState(rule: RiskRule): RuleState {
  const parameter: RuleDraft["parameter"] = {};
  for (const field of MONEY_FIELDS) {
    const value = rule.parameter?.[field];
    if (typeof value === "string" || typeof value === "number") parameter[field] = String(value).replace(".", ",");
  }
  const domains = rule.parameter?.domains;
  if (Array.isArray(domains)) parameter.domains = domains.join("\n");
  return {
    ...IDLE,
    code: rule.code,
    description: rule.description,
    draft: { points: String(rule.points), isActive: rule.isActive, parameter },
    errors: {},
  };
}

function toSettingsDraft(settings: Settings): SettingsDraft {
  return {
    thresholdSms: String(settings.thresholdSms),
    thresholdException: String(settings.thresholdException),
    tm01Minutes: String(settings.tm01Minutes),
    tm02Minutes: String(settings.tm02Minutes),
    tm03WorkHours: String(settings.tm03WorkHours),
    days: [...settings.workingHours.days].sort((a, b) => a - b),
    start: settings.workingHours.start,
    end: settings.workingHours.end,
    emails: settings.blacklist.emails.join("\n"),
    phones: settings.blacklist.phones.join("\n"),
  };
}

function parseWhole(text: string, min: number, max: number): number | null {
  if (!/^\d{1,6}$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return value >= min && value <= max ? value : null;
}

/** One entry per line (commas work too), without blanks and duplicates. */
function parseList(text: string, normalize: (entry: string) => string): string[] {
  return [...new Set(text.split(/[\n,;]/).map(normalize).filter((entry) => entry !== ""))];
}

function validateRule(
  draft: RuleDraft,
  original: RiskRule,
): { errors: RuleErrors; points: number; parameter: JsonObject | null } {
  const errors: RuleErrors = {};
  const points = parseWhole(draft.points, 0, 100);
  if (points === null) errors.points = { key: "config.invalidPoints" };

  let parameter = original.parameter;
  for (const field of MONEY_FIELDS) {
    const text = draft.parameter[field];
    if (text === undefined) continue;
    const amount = parseMoneyInput(text);
    if (amount === null) errors[field] = { key: "config.invalidAmount" };
    else parameter = { ...parameter, [field]: amount };
  }
  const { min, max } = parameter ?? {};
  if (!errors.min && !errors.max && typeof min === "string" && typeof max === "string" && Number(min) > Number(max)) {
    errors.max = { key: "config.maxBelowMin" };
  }
  if (draft.parameter.domains !== undefined) {
    const domains = parseList(draft.parameter.domains, (entry) => entry.trim().toLowerCase().replace(/^@/, ""));
    const wrong = domains.find((domain) => !DOMAIN.test(domain));
    if (wrong !== undefined) errors.domains = { key: "config.invalidDomain", params: { value: wrong } };
    else parameter = { ...parameter, domains };
  }
  return { errors, points: points ?? 0, parameter };
}

function validateSettings(draft: SettingsDraft): { errors: SettingsErrors; value: Settings } {
  const errors: SettingsErrors = {};
  const whole = (field: "thresholdSms" | "thresholdException", min: number, max: number): number => {
    const value = parseWhole(draft[field], min, max);
    if (value === null) errors[field] = { key: "config.invalidThreshold" };
    return value ?? 0;
  };
  const timer = (field: "tm01Minutes" | "tm02Minutes" | "tm03WorkHours", max: number): number => {
    const value = parseWhole(draft[field], 1, max);
    if (value === null) errors[field] = { key: "config.invalidTimer", params: { max } };
    return value ?? 0;
  };

  const thresholdSms = whole("thresholdSms", 0, 100);
  const thresholdException = whole("thresholdException", 0, 100);
  if (!errors.thresholdSms && !errors.thresholdException && thresholdSms >= thresholdException) {
    errors.thresholdException = { key: "config.thresholdOrder" };
  }
  if (draft.days.length === 0) errors.days = { key: "config.noWorkingDay" };
  if (draft.start === "" || draft.end === "" || draft.start >= draft.end) {
    errors.end = { key: "config.invalidHours" };
  }
  const emails = parseList(draft.emails, (entry) => entry.trim().toLowerCase());
  const wrongEmail = emails.find((email) => !EMAIL.test(email));
  if (wrongEmail !== undefined) errors.emails = { key: "config.invalidEmail", params: { value: wrongEmail } };
  const phones = parseList(draft.phones, (entry) => entry.replace(/\s/g, ""));
  const wrongPhone = phones.find((phone) => !PHONE.test(phone));
  if (wrongPhone !== undefined) errors.phones = { key: "config.invalidPhone", params: { value: wrongPhone } };

  return {
    errors,
    value: {
      thresholdSms,
      thresholdException,
      tm01Minutes: timer("tm01Minutes", 10_080),
      tm02Minutes: timer("tm02Minutes", 10_080),
      tm03WorkHours: timer("tm03WorkHours", 200),
      workingHours: { days: draft.days, start: draft.start, end: draft.end },
      blacklist: { emails, phones },
    },
  };
}

/** Maps server paths such as `parameter.min` or `blacklist.emails.0` to the fields of the form. */
function rejectedFields<TField extends string>(
  error: unknown,
  fields: readonly TField[],
): Partial<Record<TField, Message>> {
  const result: Partial<Record<TField, Message>> = {};
  if (!(error instanceof ApiError)) return result;
  for (const { field: path } of error.fieldErrors) {
    const field = fields.find((name) => path.split(".").includes(name));
    if (field !== undefined) result[field] = { key: "config.rejected" };
  }
  return result;
}
