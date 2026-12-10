import { type ReactNode, type Ref, type RefObject, useEffect, useId, useLayoutEffect, useRef } from "react";
import type { MessageKey } from "../../i18n";
import type { TerminalState } from "../../presenters/warehouse/TerminalPresenter";
import { useI18n } from "../common/i18nContext";
import { Key } from "./TerminalShellView";

export interface TerminalCallbacks {
  onManualCode: (code: string) => void;
  onManualSubmit: () => void;
}

/** Focuses a field whenever the presenter raises the request number. */
export function useFocusRequest(ref: RefObject<HTMLInputElement | null>, request: number): void {
  useEffect(() => {
    if (request > 0) ref.current?.focus();
  }, [ref, request]);
}

export type ShortcutHint = [keys: string, label: MessageKey];

/** The frame of every warehouse screen: prompt, code entry, feedback, content and the shortcuts. */
export function TerminalScreen({
  title,
  prompt,
  state,
  shortcuts,
  children,
  onManualCode,
  onManualSubmit,
}: TerminalCallbacks & {
  title: string;
  prompt: string;
  state: TerminalState;
  shortcuts: ShortcutHint[];
  children: ReactNode;
}) {
  const { t, m } = useI18n();
  const manualId = useId();
  const manualRef = useRef<HTMLInputElement>(null);
  useFocusRequest(manualRef, state.manualFocusRequest);
  return (
    <>
      <title>{`${title} · OrderHub`}</title>
      {state.feedback && (
        <div
          key={state.feedback.id}
          aria-hidden="true"
          data-testid="scan-flash"
          data-kind={state.feedback.kind}
          className={`scan-flash scan-flash--${state.feedback.kind}`}
        />
      )}
      <main className="flex flex-1 flex-col gap-4 px-4 py-4 lg:px-6">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
          <div>
            <h1 className="text-lg font-semibold text-t-muted">{title}</h1>
            <p className="text-[28px] leading-tight font-bold">{prompt}</p>
          </div>
          <form
            className="flex w-full max-w-xl flex-wrap items-end gap-x-3 gap-y-1"
            onSubmit={(event) => {
              event.preventDefault();
              onManualSubmit();
            }}
          >
            <label htmlFor={manualId} className="flex w-full items-center gap-2 text-base font-semibold">
              <Key>F6</Key>
              {t("terminal.manual")}
              {state.lastCode !== null && (
                <span className="ml-auto font-normal text-t-muted">
                  {t("terminal.lastCode")}: <span className="font-mono">{state.lastCode}</span>
                </span>
              )}
            </label>
            <div className="min-w-0 flex-1">
              <input
                ref={manualRef}
                id={manualId}
                className="terminal-input"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={state.manualCode}
                onChange={(event) => onManualCode(event.target.value)}
              />
            </div>
            <TerminalButton type="submit">{t("terminal.manualSubmit")}</TerminalButton>
          </form>
        </div>
        {state.banner && <TerminalBanner kind={state.banner.kind}>{m(state.banner.message)}</TerminalBanner>}
        {children}
      </main>
      <ShortcutBar shortcuts={shortcuts} />
    </>
  );
}

const BANNERS = {
  success: "bg-scan-ok text-white",
  error: "bg-scan-error text-white",
  info: "bg-t-select text-white",
};

function TerminalBanner({ kind, children }: { kind: keyof typeof BANNERS; children: ReactNode }) {
  return (
    <p
      role={kind === "error" ? "alert" : "status"}
      data-testid="terminal-banner"
      data-kind={kind}
      className={`rounded-[4px] px-5 py-3 text-[22px] leading-snug font-bold ${BANNERS[kind]}`}
    >
      {children}
    </p>
  );
}

function ShortcutBar({ shortcuts }: { shortcuts: ShortcutHint[] }) {
  const { t } = useI18n();
  const all: ShortcutHint[] = [...shortcuts, ["F6", "terminal.key.manual"], ["Esc", "terminal.key.cancel"]];
  return (
    <footer
      aria-label={t("terminal.shortcuts")}
      className="sticky bottom-0 flex flex-wrap gap-x-6 gap-y-1.5 border-t-2 border-t-line bg-[#e9edef] px-4 py-2.5 text-base lg:px-6"
    >
      {all.map(([keys, label]) => (
        <span key={keys} className="inline-flex items-center gap-2 whitespace-nowrap">
          <Key>{keys}</Key>
          {t(label)}
        </span>
      ))}
    </footer>
  );
}

const BUTTONS = {
  primary: "border-t-ink bg-t-ink text-white enabled:hover:bg-[#2b3a42]",
  secondary: "border-t-line bg-white text-t-ink enabled:hover:bg-[#e9edef]",
};

export function TerminalButton({
  variant = "secondary",
  type = "button",
  shortcut,
  disabled,
  ref,
  onClick,
  children,
}: {
  variant?: keyof typeof BUTTONS;
  type?: "button" | "submit";
  shortcut?: string;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      ref={ref}
      onClick={onClick}
      className={`inline-flex min-h-[52px] items-center justify-center gap-3 rounded-[4px] border-2 px-5 text-lg font-bold disabled:cursor-not-allowed disabled:border-[#8b979d] disabled:bg-[#e9edef] disabled:text-[#4f5d64] ${BUTTONS[variant]}`}
    >
      {children}
      {shortcut !== undefined && (
        <span aria-hidden="true">
          <Key>{shortcut}</Key>
        </span>
      )}
    </button>
  );
}

/** A question that must be answered. The safe answer has the focus, F9 gives the other one. */
export function ConfirmDialog({
  title,
  confirmLabel,
  cancelLabel,
  busy,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // A layout effect closes the dialog while it is still in the page, so the browser returns the focus.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    cancelRef.current?.focus();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={titleId}
      className="m-auto w-[min(44rem,calc(100vw-2rem))] rounded-[6px] border-4 border-scan-error bg-white p-6 text-t-ink"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id={titleId} className="text-[28px] leading-tight font-bold">
        {title}
      </h2>
      <div className="my-5 text-[22px] leading-snug">{children}</div>
      <div className="flex flex-wrap gap-3">
        <TerminalButton variant="primary" shortcut="Esc" ref={cancelRef} onClick={onCancel}>
          {cancelLabel}
        </TerminalButton>
        <TerminalButton shortcut="F9" disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </TerminalButton>
      </div>
    </dialog>
  );
}

export function TerminalEmpty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="terminal-panel flex flex-1 flex-col items-center justify-center px-6 py-14 text-center">
      <p className="text-[28px] font-bold">{title}</p>
      {children !== undefined && <p className="mt-2 text-xl text-t-muted">{children}</p>}
    </div>
  );
}
