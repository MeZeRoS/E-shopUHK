import type { ReturnIntakeState, ReturnItemRow } from "../../presenters/warehouse/ReturnIntakePresenter";
import { useI18n } from "../common/i18nContext";
import { ConfirmDialog, TerminalButton, type TerminalCallbacks, TerminalEmpty, TerminalScreen } from "./terminalParts";

export interface ReturnIntakeViewProps extends TerminalCallbacks {
  state: ReturnIntakeState;
  onOpen: (orderId: string) => void;
  onClose: () => void;
  onNext: () => void;
  onDamaged: (itemId: string, damaged: number) => void;
  onFinish: () => void;
  onConfirmIntake: () => void;
  onCancelIntake: () => void;
}

export function ReturnIntakeView(props: ReturnIntakeViewProps) {
  const { state } = props;
  const { t } = useI18n();
  return (
    <TerminalScreen
      title={t("returns.title")}
      prompt={state.current === null ? t("returns.scan") : state.current.orderNumber}
      state={state}
      onManualCode={props.onManualCode}
      onManualSubmit={props.onManualSubmit}
      shortcuts={[
        ["↑ ↓", "terminal.key.selectReturn"],
        ["← →", "terminal.key.damaged"],
        ["Enter", "terminal.key.openOrFinish"],
        ["F2", "terminal.key.nextReturn"],
        ["F9", "terminal.key.confirm"],
      ]}
    >
      {state.current === null ? <Queue {...props} /> : <Inspection {...props} current={state.current} />}
      {state.intake && (
        <ConfirmDialog
          title={t("returns.intakeTitle")}
          confirmLabel={t("returns.intakeConfirm")}
          cancelLabel={t("returns.intakeCancel")}
          busy={state.busy}
          onConfirm={props.onConfirmIntake}
          onCancel={props.onCancelIntake}
        >
          <p>{t("returns.intakeText", { order: state.intake.orderNumber })}</p>
        </ConfirmDialog>
      )}
    </TerminalScreen>
  );
}

function Queue({ state, onOpen }: ReturnIntakeViewProps) {
  const { t, code } = useI18n();
  if (state.queue.length === 0) return <TerminalEmpty title={t(state.loading ? "common.loading" : "returns.empty")} />;
  return (
    <div className="terminal-panel table-scroll relative overflow-x-auto">
      <table className="terminal-table" role="grid" aria-label={t("returns.queue")}>
        <thead>
          <tr>
            <th scope="col">{t("handover.order")}</th>
            <th scope="col">{t("handover.tracking")}</th>
            <th scope="col">{t("orders.payment")}</th>
            <th scope="col">{t("returns.quantity")}</th>
            <th scope="col">
              <span className="sr-only">{t("queue.action")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {state.queue.map((row) => (
            <tr key={row.orderId} data-testid="return-row" data-order={row.orderNumber} aria-selected={row.isSelected}>
              <td className="terminal-code whitespace-nowrap">{row.orderNumber}</td>
              <td className="terminal-code">{row.trackingNumber}</td>
              <td>{code("paymentMethod", row.paymentMethod)}</td>
              <td className="text-2xl font-bold">{row.pieces}</td>
              <td className="text-right">
                <button
                  type="button"
                  className="min-h-11 rounded-[4px] border-2 border-t-line px-4 font-bold hover:bg-[#e9edef]"
                  aria-label={t("returns.open", { order: row.orderNumber })}
                  onClick={() => onOpen(row.orderId)}
                >
                  {t("queue.open")}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Inspection({
  state,
  current,
  onClose,
  onDamaged,
  onFinish,
  onNext,
}: ReturnIntakeViewProps & { current: NonNullable<ReturnIntakeState["current"]> }) {
  const { t, code } = useI18n();
  return (
    <>
      <p className="flex flex-wrap gap-x-8 text-xl">
        <span className="terminal-code">{current.trackingNumber}</span>
        <span>{code("paymentMethod", current.paymentMethod)}</span>
      </p>
      <div className="terminal-panel table-scroll relative overflow-x-auto">
        <table className="terminal-table" role="grid" aria-label={t("order.items")}>
          <thead>
            <tr>
              <th scope="col">{t("returns.item")}</th>
              <th scope="col" className="!text-right">
                {t("returns.quantity")}
              </th>
              <th scope="col" className="!text-right">
                {t("returns.undamaged")}
              </th>
              <th scope="col" className="!text-center">
                {t("returns.damaged")}
              </th>
            </tr>
          </thead>
          <tbody>
            {current.items.map((item) => (
              <InspectionRow key={item.id} item={item} onDamaged={onDamaged} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xl font-bold" aria-live="polite" data-testid="write-off">
        {current.damagedTotal === 0
          ? t("returns.allUndamaged")
          : t("returns.damagedTotal", { count: current.damagedTotal })}
      </p>
      <div className="flex flex-wrap gap-3">
        <TerminalButton variant="primary" shortcut="Enter" disabled={state.busy} onClick={onFinish}>
          {t("returns.finish")}
        </TerminalButton>
        <TerminalButton shortcut="F2" disabled={state.busy} onClick={onNext}>
          {t("terminal.key.nextReturn")}
        </TerminalButton>
        <TerminalButton shortcut="Esc" disabled={state.busy} onClick={onClose}>
          {t("returns.close")}
        </TerminalButton>
      </div>
    </>
  );
}

const STEP_BUTTON =
  "size-12 rounded-[4px] border-2 border-t-line bg-white text-2xl font-bold enabled:hover:bg-[#e9edef] disabled:opacity-40";

function InspectionRow({
  item,
  onDamaged,
}: {
  item: ReturnItemRow;
  onDamaged: (itemId: string, damaged: number) => void;
}) {
  const { t } = useI18n();
  return (
    <tr data-testid="return-item" data-sku={item.sku} aria-selected={item.isSelected}>
      <td>
        <span className="terminal-code block">{item.sku}</span>
        {item.name}
      </td>
      <td className="terminal-count text-right">{item.quantity}</td>
      <td className="terminal-count text-right" data-testid="undamaged">
        {item.undamaged}
      </td>
      <td>
        <span className="flex items-center justify-center gap-3">
          <button
            type="button"
            className={STEP_BUTTON}
            disabled={item.damaged === 0}
            aria-label={t("returns.lessDamaged", { sku: item.sku })}
            onClick={() => onDamaged(item.id, item.damaged - 1)}
          >
            −
          </button>
          <span
            className={`terminal-count min-w-10 text-center ${item.damaged > 0 ? "text-scan-error" : ""}`}
            data-testid="damaged"
          >
            {item.damaged}
          </span>
          <button
            type="button"
            className={STEP_BUTTON}
            disabled={item.undamaged === 0}
            aria-label={t("returns.moreDamaged", { sku: item.sku })}
            onClick={() => onDamaged(item.id, item.damaged + 1)}
          >
            +
          </button>
        </span>
      </td>
    </tr>
  );
}
