import { useId, useRef } from "react";
import type { PackingState } from "../../presenters/warehouse/PackingPresenter";
import { useI18n } from "../common/i18nContext";
import {
  ConfirmDialog,
  TerminalButton,
  type TerminalCallbacks,
  TerminalEmpty,
  TerminalScreen,
  useFocusRequest,
} from "./terminalParts";

type Packaging = PackingState["packagingTypes"][number];

export interface PackingViewProps extends TerminalCallbacks {
  state: PackingState;
  onNext: () => void;
  onPackaging: (packaging: Packaging) => void;
  onWeight: (weight: string) => void;
  onPack: () => void;
  onConfirmDeviation: () => void;
  onCorrectWeight: () => void;
  onReprint: () => void;
}

const LABEL_STYLES = {
  NOT_PACKED: "border-t-line bg-white",
  WAITING_FOR_LABEL: "border-t-ink bg-t-shelf",
  PRINTING: "border-t-ink bg-t-shelf",
  PRINTED: "border-scan-ok bg-ok-wash",
  PRINT_FAILED: "border-scan-error bg-danger-wash",
};

export function PackingView(props: PackingViewProps) {
  const { state } = props;
  const { t, m, code } = useI18n();
  const { order } = state;
  return (
    <TerminalScreen
      title={t("packing.title")}
      prompt={order === null ? t("packing.scan") : order.orderNumber}
      state={state}
      onManualCode={props.onManualCode}
      onManualSubmit={props.onManualSubmit}
      shortcuts={[
        ["↑ ↓", "terminal.key.packaging"],
        ["Enter", "terminal.key.pack"],
        ["F2", "terminal.key.next"],
        ["F4", "terminal.key.reprint"],
        ["F9", "terminal.key.confirm"],
      ]}
    >
      {order === null ? (
        <TerminalEmpty title={t("packing.scan")}>{t("packing.scanText")}</TerminalEmpty>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <div className="flex flex-col gap-4">
            <section
              aria-label={t("packing.label")}
              aria-live="polite"
              data-testid="label-state"
              data-state={order.labelState}
              className={`rounded-[4px] border-4 px-5 py-4 ${LABEL_STYLES[order.labelState]}`}
            >
              <p className="text-[28px] leading-tight font-bold">{t(`packing.label.${order.labelState}`)}</p>
              <p className="mt-1 text-xl">{t(`packing.labelHint.${order.labelState}`)}</p>
              {order.trackingNumber !== null && <p className="terminal-code mt-2">{order.trackingNumber}</p>}
            </section>
            {state.canPack && <PackForm {...props} />}
            {order.packedAs && (
              <p className="text-xl">
                {t("packing.packedAs")}:{" "}
                <strong>
                  {code("packaging", order.packedAs.packaging)}, {order.packedAs.weight}
                </strong>
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <TerminalButton shortcut="F4" disabled={!state.canReprint || state.busy} onClick={props.onReprint}>
                {t("terminal.key.reprint")}
              </TerminalButton>
              <TerminalButton shortcut="F2" disabled={state.busy} onClick={props.onNext}>
                {t("terminal.key.next")}
              </TerminalButton>
            </div>
          </div>
          <div className="terminal-panel">
            <p className="flex flex-wrap justify-between gap-x-6 border-b-2 border-t-line px-4 py-3">
              <span>
                {t("orders.carrier")}: <strong>{code("carrier", order.carrierCode)}</strong>
              </span>
              <span>
                {t("packing.expected")}:{" "}
                <strong className="text-2xl whitespace-nowrap" data-testid="expected-weight">
                  {order.expectedWeight}
                </strong>
              </span>
            </p>
            <ul>
              {order.items.map((item) => (
                <li
                  key={item.sku}
                  className="flex items-center justify-between gap-4 border-b border-[#b9c3c7] px-4 py-2.5 last:border-b-0"
                >
                  <span>
                    <span className="terminal-code block">{item.sku}</span>
                    {item.name}
                  </span>
                  <span className="terminal-count whitespace-nowrap">{item.quantity}×</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {state.deviation && (
        <ConfirmDialog
          title={t("packing.deviationTitle")}
          confirmLabel={t("packing.deviationConfirm")}
          cancelLabel={t("packing.deviationCorrect")}
          busy={state.busy}
          onConfirm={props.onConfirmDeviation}
          onCancel={props.onCorrectWeight}
        >
          <p data-testid="deviation">{m(state.deviation)}</p>
        </ConfirmDialog>
      )}
    </TerminalScreen>
  );
}

function PackForm({ state, onPackaging, onWeight, onPack }: PackingViewProps) {
  const { t, m, code } = useI18n();
  const weightId = useId();
  const weightRef = useRef<HTMLInputElement>(null);
  useFocusRequest(weightRef, state.weightFocusRequest);
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onPack();
      }}
    >
      <fieldset aria-describedby={state.packagingError ? "packaging-error" : undefined}>
        <legend className="mb-1 font-semibold">{t("packing.packaging")}</legend>
        <div className="grid grid-cols-2 gap-2">
          {state.packagingTypes.map((type) => (
            <label
              key={type}
              className={`flex min-h-14 items-center gap-3 rounded-[4px] border-2 px-4 text-xl font-semibold has-focus-visible:outline-4 has-focus-visible:outline-offset-2 has-focus-visible:outline-t-select ${
                state.packaging === type
                  ? "border-t-select bg-[#e3eefb]"
                  : state.packagingError
                    ? "border-scan-error"
                    : "border-t-line"
              }`}
            >
              <input
                type="radio"
                name="packaging"
                className="size-5 accent-t-select"
                checked={state.packaging === type}
                onChange={() => onPackaging(type)}
              />
              {code("packaging", type)}
            </label>
          ))}
        </div>
        {state.packagingError && (
          <p id="packaging-error" className="mt-1 font-bold text-scan-error">
            {m(state.packagingError)}
          </p>
        )}
      </fieldset>
      <div>
        <label htmlFor={weightId} className="mb-1 block font-semibold">
          {t("packing.weight")}
        </label>
        <input
          ref={weightRef}
          id={weightId}
          className="terminal-input max-w-xs !text-[32px]"
          inputMode="numeric"
          autoComplete="off"
          aria-invalid={state.weightError !== null}
          aria-describedby={state.weightError ? "weight-error" : undefined}
          value={state.weight}
          onChange={(event) => onWeight(event.target.value)}
        />
        {state.weightError && (
          <p id="weight-error" className="mt-1 font-bold text-scan-error">
            {m(state.weightError)}
          </p>
        )}
      </div>
      <div>
        <TerminalButton type="submit" variant="primary" shortcut="Enter" disabled={state.busy}>
          {t("packing.submit")}
        </TerminalButton>
      </div>
    </form>
  );
}
