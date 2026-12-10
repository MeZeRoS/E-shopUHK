import type {
  AdminConfigState,
  RuleDraft,
  RuleField,
  RuleState,
  SectionStatus,
  SettingsDraft,
  SettingsState,
} from "../../presenters/AdminConfigPresenter";
import { useI18n } from "../common/i18nContext";
import { Button, Field, Loading, LoadError, PageHeader, Panel } from "../common/ui";

export interface AdminConfigViewProps {
  state: AdminConfigState;
  onRetry: () => void;
  onRule: (code: string, patch: Partial<Omit<RuleDraft, "parameter">>) => void;
  onRuleParameter: (code: string, field: Exclude<RuleField, "points">, value: string) => void;
  onSaveRule: (code: string) => void;
  onSettings: (patch: Partial<SettingsDraft>) => void;
  onToggleDay: (day: number) => void;
  onSaveSettings: () => void;
}

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const AMOUNTS = ["min", "max", "above"] as const;

export function AdminConfigView(props: AdminConfigViewProps) {
  const { state } = props;
  const { t } = useI18n();
  return (
    <>
      <PageHeader
        title={t("config.title")}
        meta={
          <>
            <span>{t("config.intro")}</span>
            {state.settings && (
              <span data-testid="rules-version">{t("config.version", { version: state.rulesVersion })}</span>
            )}
          </>
        }
      />
      {state.error && <LoadError error={state.error} onRetry={props.onRetry} />}
      {state.loading && state.settings === null && <Loading />}
      {state.settings && (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <Panel title={t("config.rules")} flush>
            {state.rules.map((rule) => (
              <RuleForm key={rule.code} {...props} rule={rule} />
            ))}
          </Panel>
          <Panel title={t("config.settings")}>
            <SettingsForm {...props} settings={state.settings} />
          </Panel>
        </div>
      )}
    </>
  );
}

function SaveStatus({ section }: { section: SectionStatus }) {
  const { t, m } = useI18n();
  if (section.error) {
    return (
      <span role="alert" className="text-sm font-semibold text-danger">
        {m(section.error)}
      </span>
    );
  }
  return (
    <span role="status" className="text-sm font-semibold">
      {section.saved && <span className="text-ok">{t("common.saved")}</span>}
      {section.dirty && !section.saving && <span className="text-warn">{t("common.unsaved")}</span>}
    </span>
  );
}

function RuleForm({
  rule,
  onRule,
  onRuleParameter,
  onSaveRule,
}: Pick<AdminConfigViewProps, "onRule" | "onRuleParameter" | "onSaveRule"> & { rule: RuleState }) {
  const { t } = useI18n();
  const { parameter } = rule.draft;
  return (
    <form
      noValidate
      aria-label={t("config.rule", { code: rule.code })}
      data-testid={`rule-${rule.code}`}
      className="border-b border-line px-4 py-3 last:border-b-0"
      onSubmit={(event) => {
        event.preventDefault();
        onSaveRule(rule.code);
      }}
    >
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className={`text-sm ${rule.draft.isActive ? "" : "text-muted"}`}>
          <strong className="code mr-3">{rule.code}</strong>
          {rule.description}
        </p>
        <SaveStatus section={rule} />
      </div>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <Field label={t("config.points")} error={rule.errors.points} className="w-20">
          {(field) => (
            <input
              {...field}
              className="control"
              inputMode="numeric"
              autoComplete="off"
              value={rule.draft.points}
              onChange={(event) => onRule(rule.code, { points: event.target.value })}
            />
          )}
        </Field>
        {AMOUNTS.filter((name) => parameter[name] !== undefined).map((name) => (
          <Field key={name} label={t(`config.${name}`)} error={rule.errors[name]} className="w-28">
            {(field) => (
              <input
                {...field}
                className="control"
                inputMode="decimal"
                autoComplete="off"
                value={parameter[name]}
                onChange={(event) => onRuleParameter(rule.code, name, event.target.value)}
              />
            )}
          </Field>
        ))}
        <label className="flex items-center gap-2 pt-[30px] text-sm">
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={rule.draft.isActive}
            onChange={(event) => onRule(rule.code, { isActive: event.target.checked })}
          />
          {t("config.active")}
        </label>
        <div className="ml-auto pt-[23px]">
          <Button
            type="submit"
            variant={rule.dirty ? "primary" : "secondary"}
            disabled={!rule.dirty || rule.saving}
            aria-label={t("config.saveRule", { code: rule.code })}
          >
            {t(rule.saving ? "common.saving" : "common.save")}
          </Button>
        </div>
      </div>
      {parameter.domains !== undefined && (
        <Field
          label={t("config.domains")}
          error={rule.errors.domains}
          hint={t("config.onePerLine")}
          className="mt-3 max-w-md"
        >
          {(field) => (
            <textarea
              {...field}
              className="control code"
              rows={5}
              spellCheck={false}
              value={parameter.domains}
              onChange={(event) => onRuleParameter(rule.code, "domains", event.target.value)}
            />
          )}
        </Field>
      )}
    </form>
  );
}

function SettingsForm({
  settings,
  onSettings,
  onToggleDay,
  onSaveSettings,
}: Pick<AdminConfigViewProps, "onSettings" | "onToggleDay" | "onSaveSettings"> & { settings: SettingsState }) {
  const { t, m } = useI18n();
  const { draft, errors } = settings;
  const numberField = (
    name: "thresholdSms" | "thresholdException" | "tm01Minutes" | "tm02Minutes" | "tm03WorkHours",
    label: string,
  ) => (
    <Field label={label} error={errors[name]}>
      {(field) => (
        <input
          {...field}
          className="control"
          inputMode="numeric"
          autoComplete="off"
          value={draft[name]}
          onChange={(event) => onSettings({ [name]: event.target.value })}
        />
      )}
    </Field>
  );
  const listField = (name: "emails" | "phones", label: string, hint: string) => (
    <Field label={label} error={errors[name]} hint={hint}>
      {(field) => (
        <textarea
          {...field}
          className="control code"
          rows={5}
          spellCheck={false}
          value={draft[name]}
          onChange={(event) => onSettings({ [name]: event.target.value })}
        />
      )}
    </Field>
  );
  const legend = "mb-2 text-sm font-semibold";
  return (
    <form
      noValidate
      data-testid="settings"
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        onSaveSettings();
      }}
    >
      <fieldset>
        <legend className={legend}>{t("config.thresholds")}</legend>
        <div className="grid items-end gap-4 sm:grid-cols-2">
          {numberField("thresholdSms", t("config.thresholdSms"))}
          {numberField("thresholdException", t("config.thresholdException"))}
        </div>
      </fieldset>
      <fieldset>
        <legend className={legend}>{t("config.timers")}</legend>
        <div className="grid items-end gap-4 sm:grid-cols-3">
          {numberField("tm01Minutes", t("config.tm01"))}
          {numberField("tm02Minutes", t("config.tm02"))}
          {numberField("tm03WorkHours", t("config.tm03"))}
        </div>
      </fieldset>
      <fieldset>
        <legend className={legend}>{t("config.workingHours")}</legend>
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div role="group" aria-label={t("config.days")}>
            <p className="mb-1 text-[13px] font-semibold text-muted">{t("config.days")}</p>
            <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
              {DAYS.map((day) => (
                <label key={day} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    checked={draft.days.includes(day)}
                    onChange={() => onToggleDay(day)}
                  />
                  {t(`config.day.${day}`)}
                </label>
              ))}
            </div>
            {errors.days && (
              <p role="alert" className="text-[13px] font-semibold text-danger">
                {m(errors.days)}
              </p>
            )}
          </div>
          <div className="flex gap-4">
            <Field label={t("config.start")} className="w-32">
              {(field) => (
                <input
                  {...field}
                  className="control"
                  type="time"
                  value={draft.start}
                  onChange={(event) => onSettings({ start: event.target.value })}
                />
              )}
            </Field>
            <Field label={t("config.end")} error={errors.end} className="w-32">
              {(field) => (
                <input
                  {...field}
                  className="control"
                  type="time"
                  value={draft.end}
                  onChange={(event) => onSettings({ end: event.target.value })}
                />
              )}
            </Field>
          </div>
        </div>
      </fieldset>
      <fieldset>
        <legend className={legend}>{t("config.blacklist")}</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          {listField("emails", t("config.blacklistEmails"), t("config.onePerLine"))}
          {listField("phones", t("config.blacklistPhones"), t("config.phoneHint"))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
        <SaveStatus section={settings} />
        <Button type="submit" variant="primary" disabled={!settings.dirty || settings.saving}>
          {t(settings.saving ? "common.saving" : "config.saveSettings")}
        </Button>
      </div>
    </form>
  );
}
