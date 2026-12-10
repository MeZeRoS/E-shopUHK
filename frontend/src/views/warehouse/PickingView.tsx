import { Link } from "react-router";
import type { PickingRow, PickingState } from "../../presenters/warehouse/PickingPresenter";
import { useI18n } from "../common/i18nContext";
import { ConfirmDialog, TerminalButton, type TerminalCallbacks, TerminalEmpty, TerminalScreen } from "./terminalParts";

export interface PickingViewProps extends TerminalCallbacks {
  state: PickingState;
  onNext: () => void;
  onComplete: () => void;
  onSelect: (itemId: string) => void;
  onReportMissing: () => void;
  onConfirmMissing: () => void;
  onCancelMissing: () => void;
}

export function PickingView({ state, onNext, onComplete, onSelect, onReportMissing, ...props }: PickingViewProps) {
  const { t } = useI18n();
  const { order, missing, lastCompleted } = state;
  return (
    <TerminalScreen
      title={t("picking.title")}
      prompt={t(order === null ? "picking.empty" : state.canComplete ? "picking.allScanned" : "picking.scan")}
      state={state}
      onManualCode={props.onManualCode}
      onManualSubmit={props.onManualSubmit}
      shortcuts={[
        ["Enter", "terminal.key.complete"],
        ["F2", "terminal.key.next"],
        ["↑ ↓", "terminal.key.selectItem"],
        ["F8", "terminal.key.missing"],
      ]}
    >
      {lastCompleted && (
        <p>
          <Link to={lastCompleted.packingPath} className="font-bold text-t-select underline underline-offset-4">
            {t("picking.goToPacking", { order: lastCompleted.orderNumber })}
          </Link>
        </p>
      )}
      {order === null ? (
        <TerminalEmpty title={t(state.loading ? "common.loading" : "picking.empty")}>
          {state.loading ? undefined : t("picking.emptyText")}
        </TerminalEmpty>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
            <p className="terminal-code !text-[30px]" data-testid="picking-order">
              {order.orderNumber}
            </p>
            {order.isLimitedDrop && (
              <p className="rounded-[3px] bg-t-ink px-3 py-1 font-bold text-white">{t("order.limitedDrop")}</p>
            )}
            <p className="text-t-muted">
              {t("orders.created")}: {order.createdAt}
            </p>
            <p className="text-t-muted">{t("picking.waiting", { count: order.waitingCount })}</p>
            <p className="ml-auto flex items-baseline gap-3">
              {t("picking.progress")}
              <span className="terminal-count" data-testid="picking-progress">
                {order.progress}
              </span>
            </p>
          </div>
          <div className="terminal-panel table-scroll relative overflow-x-auto">
            <table className="terminal-table" role="grid" aria-label={t("order.items")}>
              <thead>
                <tr>
                  <th scope="col">{t("order.location")}</th>
                  <th scope="col">{t("order.product")}</th>
                  <th scope="col">{t("order.ean")}</th>
                  <th scope="col" className="!text-right">
                    {t("picking.progress")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {order.rows.map((row) => (
                  <ItemRow key={row.id} row={row} onSelect={onSelect} />
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-3">
            <TerminalButton
              variant="primary"
              shortcut="Enter"
              disabled={!state.canComplete || state.busy}
              onClick={onComplete}
            >
              {t("terminal.key.complete")}
            </TerminalButton>
            <TerminalButton shortcut="F2" disabled={state.busy} onClick={onNext}>
              {t("terminal.key.next")}
            </TerminalButton>
            <TerminalButton shortcut="F8" disabled={state.canComplete || state.busy} onClick={onReportMissing}>
              {t("terminal.key.missing")}
            </TerminalButton>
          </div>
        </>
      )}
      {missing && (
        <ConfirmDialog
          title={t("picking.missingTitle")}
          confirmLabel={t("picking.missingConfirm")}
          cancelLabel={t("picking.missingCancel")}
          busy={state.busy}
          onConfirm={props.onConfirmMissing}
          onCancel={props.onCancelMissing}
        >
          <p className="mb-3 flex flex-wrap items-center gap-4">
            <span className="shelf-sign">{missing.location}</span>
            <span>
              <span className="terminal-code block">{missing.sku}</span>
              {missing.name}
            </span>
          </p>
          <p>{t("picking.missingText")}</p>
        </ConfirmDialog>
      )}
    </TerminalScreen>
  );
}

function ItemRow({ row, onSelect }: { row: PickingRow; onSelect: (itemId: string) => void }) {
  return (
    <tr
      data-testid="picking-item"
      data-sku={row.sku}
      data-done={row.isDone}
      aria-selected={row.isSelected}
      onClick={() => onSelect(row.id)}
    >
      <td>
        <span className={`shelf-sign ${row.isDone ? "shelf-sign--done" : ""}`} data-testid="location">
          {row.location}
        </span>
      </td>
      <td>
        <span className="terminal-code block">{row.sku}</span>
        {row.name}
      </td>
      <td className="terminal-code">{row.ean}</td>
      <td className="text-right">
        <span className={`terminal-count whitespace-nowrap ${row.isDone ? "text-[#0a6b35]" : ""}`} data-testid="count">
          {row.count}
        </span>
      </td>
    </tr>
  );
}
