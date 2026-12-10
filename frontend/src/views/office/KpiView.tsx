import type { KpiDay, KpiPreset, KpiState, KpiViewModel } from "../../presenters/KpiPresenter";
import { useI18n } from "../common/i18nContext";
import { Button, Empty, Field, Loading, LoadError, PageHeader, Panel, TableScroll } from "../common/ui";

export interface KpiViewProps {
  state: KpiState;
  onPreset: (preset: KpiPreset) => void;
  onRange: (patch: { dateFrom?: string; dateTo?: string }) => void;
  onInspectDay: (date: string | null) => void;
  onRetry: () => void;
}

const PRESETS: KpiPreset[] = ["today", "week", "month"];
const ROUTES = ["stp", "sms", "exception"] as const;
type Route = (typeof ROUTES)[number];
const FILLS: Record<Route, string> = {
  stp: "fill-route-stp",
  sms: "fill-route-sms",
  exception: "fill-route-exception",
};
const SWATCHES: Record<Route, string> = { stp: "bg-route-stp", sms: "bg-route-sms", exception: "bg-route-exception" };

export function KpiView({ state, onPreset, onRange, onInspectDay, onRetry }: KpiViewProps) {
  const { t } = useI18n();
  const { kpi } = state;
  return (
    <>
      <PageHeader title={t("kpi.title")} />
      <div className="panel mb-4 flex flex-wrap items-start gap-x-5 gap-y-3 p-3">
        <fieldset>
          <legend className="mb-1 text-[13px] font-semibold text-muted">{t("kpi.period")}</legend>
          <div className="flex gap-1">
            {PRESETS.map((preset) => (
              <Button
                key={preset}
                variant={state.preset === preset ? "primary" : "secondary"}
                aria-pressed={state.preset === preset}
                onClick={() => onPreset(preset)}
              >
                {t(`kpi.${preset}`)}
              </Button>
            ))}
          </div>
        </fieldset>
        <Field label={t("common.dateFrom")} error={state.dateError} className="w-40">
          {(field) => (
            <input
              {...field}
              className="control"
              type="date"
              value={state.dateFrom}
              onChange={(event) => onRange({ dateFrom: event.target.value })}
            />
          )}
        </Field>
        <Field label={t("common.dateTo")} className="w-40">
          {(field) => (
            <input
              {...field}
              className="control"
              type="date"
              value={state.dateTo}
              onChange={(event) => onRange({ dateTo: event.target.value })}
            />
          )}
        </Field>
      </div>
      {state.error && <LoadError error={state.error} onRetry={onRetry} />}
      {state.loading && kpi === null && <Loading />}
      {kpi && (
        <div className={`flex flex-col gap-4 ${state.loading ? "opacity-60" : ""}`} aria-busy={state.loading}>
          <div className="grid items-stretch gap-4 lg:grid-cols-[2fr_1fr]">
            <SharePanel kpi={kpi} />
            <LeadTimePanel kpi={kpi} />
          </div>
          {!kpi.isEmpty && <DailyPanel kpi={kpi} activeDay={state.activeDay} onInspectDay={onInspectDay} />}
        </div>
      )}
    </>
  );
}

function Target({ text, met }: { text: string; met: boolean }) {
  const { t } = useI18n();
  return (
    <p className="text-sm text-muted">
      {t("kpi.target", { value: text })}:{" "}
      <strong className={met ? "text-ok" : "text-warn"}>{t(met ? "kpi.onTarget" : "kpi.offTarget")}</strong>
    </p>
  );
}

function SharePanel({ kpi }: { kpi: KpiViewModel }) {
  const { t } = useI18n();
  const boundaries = [kpi.shares.stp, kpi.shares.stp + kpi.shares.sms].filter((value) => value > 0 && value < 100);
  return (
    <Panel
      title={t("kpi.share")}
      aside={
        <>
          {t("kpi.routed")}: <strong data-testid="kpi-total">{kpi.totalRouted}</strong>
        </>
      }
    >
      {kpi.isEmpty ? (
        <Empty title={t("kpi.empty")} />
      ) : (
        <>
          <dl className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-4">
            {ROUTES.map((route) => (
              <div key={route} className="flex flex-col-reverse justify-end">
                <dt className="flex items-center gap-2 text-sm text-muted">
                  <span aria-hidden="true" className={`size-2.5 rounded-[2px] ${SWATCHES[route]}`} />
                  {t(`kpi.${route}`)}
                </dt>
                <dd className="text-[34px] leading-tight font-semibold" data-testid={`kpi-${route}`}>
                  {kpi[route]}
                </dd>
              </div>
            ))}
          </dl>
          <svg aria-hidden="true" className="mb-3 block h-2 w-full rounded-full">
            <rect width={`${kpi.shares.stp}%`} height="100%" className={FILLS.stp} />
            <rect x={`${kpi.shares.stp}%`} width={`${kpi.shares.sms}%`} height="100%" className={FILLS.sms} />
            <rect
              x={`${kpi.shares.stp + kpi.shares.sms}%`}
              width={`${kpi.shares.exception}%`}
              height="100%"
              className={FILLS.exception}
            />
            {boundaries.map((value) => (
              <rect key={value} x={`${value}%`} width="2" height="100%" className="fill-surface" />
            ))}
          </svg>
          <Target text={t("kpi.atLeast", { value: kpi.stpTarget })} met={kpi.stpOnTarget} />
        </>
      )}
    </Panel>
  );
}

function LeadTimePanel({ kpi }: { kpi: KpiViewModel }) {
  const { t } = useI18n();
  return (
    <Panel title={t("kpi.leadTime")}>
      {kpi.leadTime === null ? (
        <p className="text-sm text-muted">{t("kpi.noLeadTime")}</p>
      ) : (
        <>
          <p className="text-[34px] leading-tight font-semibold" data-testid="kpi-lead-time">
            {kpi.leadTime}
          </p>
          <p className="mb-3 text-sm text-muted">{t("kpi.leadTimeNote")}</p>
          <Target text={t("kpi.atMost", { value: kpi.leadTimeTarget })} met={kpi.leadTimeOnTarget} />
        </>
      )}
      <p className="mt-3 border-t border-line pt-3 text-sm text-muted">
        {t("kpi.handedOver")}: <strong className="text-ink">{kpi.handedOver}</strong>
      </p>
    </Panel>
  );
}

const PLOT = { top: 10, height: 180, left: 48, bar: 22 };

function DailyPanel({
  kpi,
  activeDay,
  onInspectDay,
}: {
  kpi: KpiViewModel;
  activeDay: KpiDay | null;
  onInspectDay: KpiViewProps["onInspectDay"];
}) {
  const { t } = useI18n();
  const slot = kpi.days.length > 14 ? 32 : 72;
  const labelEvery = slot < 50 ? 2 : 1;
  const width = PLOT.left + kpi.days.length * slot;
  const bottom = PLOT.top + PLOT.height;
  const scale = (value: number) => (value / kpi.axisMax) * PLOT.height;
  return (
    <Panel title={t("kpi.daily")}>
      <div className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted">
        {ROUTES.map((route) => (
          <span key={route} className="inline-flex items-center gap-2">
            <span aria-hidden="true" className={`size-2.5 rounded-[2px] ${SWATCHES[route]}`} />
            {t(`kpi.${route}`)}
            {activeDay && <strong className="text-ink">{activeDay[route]}</strong>}
          </span>
        ))}
        <span className="ml-auto min-w-16 text-right font-semibold text-ink">{activeDay?.label}</span>
      </div>
      <div className="overflow-x-auto" onMouseLeave={() => onInspectDay(null)}>
        <svg width={width} height={bottom + 28} role="group" aria-label={t("kpi.daily")} className="block text-[13px]">
          {[0, kpi.axisMax / 2, kpi.axisMax].map((tick) => (
            <g key={tick}>
              <line
                x1={PLOT.left}
                x2={width}
                y1={bottom - scale(tick)}
                y2={bottom - scale(tick)}
                className={tick === 0 ? "stroke-control" : "stroke-line"}
              />
              <text x={PLOT.left - 10} y={bottom - scale(tick) + 4} textAnchor="end" className="fill-muted">
                {tick}
              </text>
            </g>
          ))}
          {kpi.days.map((day, index) => (
            <DayColumn
              key={day.date}
              day={day}
              x={PLOT.left + index * slot}
              slot={slot}
              bottom={bottom}
              scale={scale}
              showLabel={index % labelEvery === 0}
              isActive={activeDay?.date === day.date}
              onInspect={() => onInspectDay(day.date)}
            />
          ))}
        </svg>
      </div>
      <details className="mt-2 text-sm">
        <summary className="text-link inline-block py-1">{t("kpi.dailyTable")}</summary>
        <TableScroll label={t("kpi.daily")}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{t("kpi.day")}</th>
                {ROUTES.map((route) => (
                  <th key={route} scope="col" className="num">
                    {t(`kpi.${route}`)}
                  </th>
                ))}
                <th scope="col" className="num">
                  {t("order.total")}
                </th>
              </tr>
            </thead>
            <tbody>
              {kpi.days.map((day) => (
                <tr key={day.date}>
                  <th scope="row">{day.label}</th>
                  <td className="num">{day.stp}</td>
                  <td className="num">{day.sms}</td>
                  <td className="num">{day.exception}</td>
                  <td className="num">{day.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </details>
    </Panel>
  );
}

function DayColumn({
  day,
  x,
  slot,
  bottom,
  scale,
  showLabel,
  isActive,
  onInspect,
}: {
  day: KpiDay;
  x: number;
  slot: number;
  bottom: number;
  scale: (value: number) => number;
  showLabel: boolean;
  isActive: boolean;
  onInspect: () => void;
}) {
  const { t } = useI18n();
  const segments = ROUTES.filter((route) => day[route] > 0).map((route, index, shown) => {
    const below = shown.slice(0, index).reduce((sum, name) => sum + day[name], 0);
    return { route, y: bottom - scale(below + day[route]), height: scale(day[route]), isFirst: index === 0 };
  });
  return (
    <g
      tabIndex={0}
      role="img"
      aria-label={`${day.label} ${ROUTES.map((route) => `${t(`kpi.${route}`)}: ${day[route]}`).join(", ")}`}
      onMouseEnter={onInspect}
      onFocus={onInspect}
    >
      <rect x={x} y={PLOT.top} width={slot} height={PLOT.height} className={isActive ? "fill-sunken" : "fill-transparent"} />
      {segments.map((segment) => (
        <rect
          key={segment.route}
          x={x + (slot - PLOT.bar) / 2}
          y={segment.y}
          width={PLOT.bar}
          height={Math.max(1, segment.height - (segment.isFirst ? 0 : 2))}
          className={FILLS[segment.route]}
        />
      ))}
      {showLabel && (
        <text x={x + slot / 2} y={bottom + 20} textAnchor="middle" className="fill-muted">
          {day.label}
        </text>
      )}
    </g>
  );
}
