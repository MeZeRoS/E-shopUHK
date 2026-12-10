import { type ComponentProps, type ReactNode, useId } from "react";
import { LANGUAGES, type Message } from "../../i18n";
import type { PagerState } from "../../presenters/paging";
import { useI18n } from "./i18nContext";

type Variant = "primary" | "secondary" | "danger" | "quiet";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-white border-accent enabled:hover:bg-accent-strong",
  secondary: "bg-surface text-ink border-control enabled:hover:bg-sunken",
  danger: "bg-surface text-danger border-danger enabled:hover:bg-danger-wash",
  quiet: "bg-transparent text-accent border-transparent enabled:hover:underline underline-offset-4",
};

export function Button({
  variant = "secondary",
  className = "",
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: Variant }) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-9 items-center justify-center rounded-[3px] border px-3.5 py-1.5 text-sm font-semibold whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-55 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

export function Field({
  label,
  error = null,
  hint,
  className = "",
  children,
}: {
  label: string;
  error?: Message | null;
  hint?: string;
  className?: string;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string | undefined }) => ReactNode;
}) {
  const { m } = useI18n();
  const id = useId();
  const noteId = `${id}-note`;
  const hasNote = error !== null || hint !== undefined;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-[13px] font-semibold text-muted">
        {label}
      </label>
      {children({ id, "aria-invalid": error !== null, "aria-describedby": hasNote ? noteId : undefined })}
      {hasNote && (
        <p
          id={noteId}
          role={error ? "alert" : undefined}
          className={`mt-1 text-[13px] ${error ? "font-semibold text-danger" : "text-subtle"}`}
        >
          {error ? m(error) : hint}
        </p>
      )}
    </div>
  );
}

const BANNERS = {
  error: "border-danger bg-danger-wash text-danger-strong",
  warning: "border-warn bg-warn-wash text-warn",
  success: "border-ok bg-ok-wash text-ok",
  info: "border-accent bg-accent-wash text-accent-strong",
};

export function Banner({ kind, children }: { kind: keyof typeof BANNERS; children: ReactNode }) {
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[3px] border-l-4 px-4 py-2.5 text-sm font-medium ${BANNERS[kind]}`}
    >
      {children}
    </div>
  );
}

/** The error of a screen that has nothing to show, or that shows older data below it. */
export function LoadError({ error, onRetry }: { error: Message; onRetry: () => void }) {
  const { t, m } = useI18n();
  return (
    <Banner kind="error">
      <span>{m(error)}</span>
      <Button onClick={onRetry}>{t("common.retry")}</Button>
    </Banner>
  );
}

export function Loading() {
  const { t } = useI18n();
  return (
    <p role="status" className="px-4 py-10 text-center text-sm text-muted">
      {t("common.loading")}
    </p>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-4 py-12 text-center">
      <p className="font-semibold">{title}</p>
      {children !== undefined && <div className="mt-1 text-sm text-muted">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, meta, actions }: { title: string; meta?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <title>{`${title} · OrderHub`}</title>
      <div className="min-w-0">
        <h1 className="text-[22px] leading-tight font-semibold">{title}</h1>
        {meta !== undefined && (
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">{meta}</div>
        )}
      </div>
      {actions !== undefined && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({
  title,
  aside,
  flush = false,
  children,
}: {
  title: string;
  aside?: ReactNode;
  /** For tables, which bring their own padding. */
  flush?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="panel">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-2.5">
        <h2 id={id} className="text-[15px] font-semibold">
          {title}
        </h2>
        {aside !== undefined && <div className="text-[13px] text-muted">{aside}</div>}
      </div>
      <div className={flush ? "" : "p-4"}>{children}</div>
    </section>
  );
}

/** Wide tables scroll inside their panel, also with the keyboard. */
export function TableScroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="table-scroll relative overflow-x-auto" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

type Tone = "neutral" | "info" | "ok" | "warn" | "danger";

const DOTS: Record<Tone, string> = {
  neutral: "bg-control",
  info: "bg-accent",
  ok: "bg-ok",
  warn: "bg-[#c98a12]",
  danger: "bg-danger",
};

const TONES: Partial<Record<string, Tone>> = {
  CEKA_NA_PLATBU: "warn",
  CEKA_NA_OVERENI_COD: "warn",
  VYJIMKA: "danger",
  SCHVALENA_K_PRIPRAVE: "info",
  V_PRIPRAVE: "info",
  VYCHYSTANO: "info",
  PRIPRAVENA: "info",
  PREDANA_DOPRAVCI: "info",
  PREDANA: "info",
  DORUCENA: "ok",
  VRACENA: "warn",
  OTEVRENA: "warn",
  V_RESENI: "info",
  SCHVALENA: "ok",
  PRIJATA: "ok",
  NESOULAD: "danger",
  ODESLANO: "ok",
  CHYBA: "danger",
};

export function Status({
  group,
  value,
}: {
  group: "orderStatus" | "exceptionStatus" | "paymentStatus" | "shipmentStatus" | "notificationStatus";
  value: string;
}) {
  const { code } = useI18n();
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-[1px] ${DOTS[TONES[value] ?? "neutral"]}`} />
      {code(group, value)}
    </span>
  );
}

export function SlaBadge({ dueAt, breached }: { dueAt: string; breached: boolean }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="sla" data-breached={breached}>
      {breached && (
        <span className="rounded-[3px] bg-danger px-2 py-0.5 text-[13px] font-semibold whitespace-nowrap text-white">
          {t("queue.slaBreached")}
        </span>
      )}
      <span className={`whitespace-nowrap ${breached ? "font-semibold text-danger" : ""}`}>{dueAt}</span>
    </span>
  );
}

export function Facts({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-5 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Pager({ pager, onPage }: { pager: PagerState; onPage: (page: number) => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-sm text-muted">
      <span data-testid="total">{t("common.total", { count: pager.total })}</span>
      {pager.pageCount > 1 && (
        <nav aria-label={t("common.pagination")} className="flex items-center gap-3">
          <Button disabled={!pager.hasPrevious} onClick={() => onPage(pager.page - 1)}>
            {t("common.previous")}
          </Button>
          <span>{t("common.page", { page: pager.page, count: pager.pageCount })}</span>
          <Button disabled={!pager.hasNext} onClick={() => onPage(pager.page + 1)}>
            {t("common.next")}
          </Button>
        </nav>
      )}
    </div>
  );
}

const LANGUAGE_NAMES = { cs: "Čeština", en: "English" };

export function LanguageSwitch({ onDark = false }: { onDark?: boolean }) {
  const { t, language, setLanguage } = useI18n();
  const active = onDark ? "bg-white text-ink" : "bg-ink text-white";
  const idle = onDark ? "text-white hover:bg-white/15" : "text-muted hover:bg-sunken";
  return (
    <div role="group" aria-label={t("common.language")} className="flex gap-0.5">
      {LANGUAGES.map((item) => (
        <button
          key={item}
          type="button"
          lang={item}
          aria-label={LANGUAGE_NAMES[item]}
          aria-pressed={item === language}
          onClick={() => setLanguage(item)}
          className={`min-h-8 min-w-9 rounded-[3px] px-2 font-semibold uppercase ${item === language ? active : idle}`}
        >
          {item}
        </button>
      ))}
    </div>
  );
}

/** Barcode bars next to the name. */
export function Brand() {
  return (
    <span className="inline-flex items-center gap-2.5 font-semibold tracking-tight">
      <svg viewBox="0 0 22 16" aria-hidden="true" className="h-4 w-[22px] shrink-0" fill="var(--terminal-shelf)">
        <path d="M0 0h3v16H0zM5 0h1v16H5zM8 0h2v16H8zM12 0h4v16h-4zM18 0h1v16h-1zM20.500 0H22v16h-1.500z" />
      </svg>
      OrderHub
    </span>
  );
}
