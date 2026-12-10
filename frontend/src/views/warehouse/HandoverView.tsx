import { useEffect, useRef } from "react";
import type { HandoverState } from "../../presenters/warehouse/HandoverPresenter";
import { useI18n } from "../common/i18nContext";
import { ConfirmDialog, TerminalButton, type TerminalCallbacks, TerminalEmpty, TerminalScreen } from "./terminalParts";

export interface HandoverViewProps extends TerminalCallbacks {
  state: HandoverState;
  onCarrier: (carrier: HandoverState["carriers"][number]) => void;
  onReload: () => void;
  onConfirm: () => void;
  onConfirmUnscanned: () => void;
  onCancelConfirm: () => void;
}

export function HandoverView({ state, onCarrier, onReload, onConfirm, ...props }: HandoverViewProps) {
  const { t, code } = useI18n();
  const { carrier, result, unscanned } = state;
  return (
    <TerminalScreen
      title={t("handover.title")}
      prompt={t(carrier === null ? "handover.chooseCarrier" : "handover.scan")}
      state={state}
      onManualCode={props.onManualCode}
      onManualSubmit={props.onManualSubmit}
      shortcuts={[
        ["↑ ↓", "terminal.key.carrier"],
        ["Enter", "terminal.key.handover"],
        ["F2", "terminal.key.reload"],
        ["F9", "terminal.key.confirm"],
      ]}
    >
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <div role="group" aria-label={t("handover.carrier")} className="flex flex-wrap gap-2">
          {state.carriers.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={item === carrier}
              disabled={state.busy}
              onClick={() => onCarrier(item)}
              className={`min-h-14 rounded-[4px] border-2 px-6 text-[22px] font-bold ${
                item === carrier ? "border-t-select bg-t-select text-white" : "border-t-line bg-white hover:bg-[#e9edef]"
              }`}
            >
              {code("carrier", item)}
            </button>
          ))}
        </div>
        {carrier !== null && (
          <p className="text-2xl font-bold tabular-nums" data-testid="handover-progress">
            {t("handover.progress", { scanned: state.scannedCount, total: state.parcels.length })}
          </p>
        )}
      </div>
      {result && <ProtocolLink key={result.protocolUrl} url={result.protocolUrl} />}
      {carrier === null ? (
        <TerminalEmpty title={t("handover.chooseCarrier")}>{t("handover.chooseCarrierText")}</TerminalEmpty>
      ) : state.parcels.length === 0 ? (
        <TerminalEmpty title={t(state.loading ? "common.loading" : "handover.empty")} />
      ) : (
        <div className="terminal-panel table-scroll relative overflow-x-auto">
          <table className="terminal-table">
            <thead>
              <tr>
                <th scope="col">{t("handover.tracking")}</th>
                <th scope="col">{t("handover.order")}</th>
                <th scope="col" className="!text-right">
                  {t("handover.weight")}
                </th>
                <th scope="col" className="!text-right">
                  {t("handover.cod")}
                </th>
                <th scope="col">{t("handover.state")}</th>
              </tr>
            </thead>
            <tbody>
              {state.parcels.map((parcel) => (
                <tr
                  key={parcel.trackingNumber}
                  data-testid="parcel"
                  data-tracking={parcel.trackingNumber}
                  data-scanned={parcel.isScanned}
                  className={parcel.isScanned ? "bg-ok-wash" : ""}
                >
                  <td className="terminal-code">{parcel.trackingNumber}</td>
                  <td className="font-mono text-xl whitespace-nowrap">{parcel.orderNumber}</td>
                  <td className="text-right text-xl whitespace-nowrap">{parcel.weight}</td>
                  <td className="text-right text-xl whitespace-nowrap">{parcel.cod}</td>
                  <td className={`font-bold ${parcel.isScanned ? "text-[#0a6b35]" : "text-t-muted"}`}>
                    {t(parcel.isScanned ? "handover.loaded" : "handover.notLoaded")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {carrier !== null && (
        <div className="flex flex-wrap gap-3">
          <TerminalButton
            variant="primary"
            shortcut="Enter"
            disabled={!state.canConfirm || state.busy}
            onClick={onConfirm}
          >
            {t("handover.confirm")}
          </TerminalButton>
          <TerminalButton shortcut="F2" disabled={state.busy} onClick={onReload}>
            {t("terminal.key.reload")}
          </TerminalButton>
        </div>
      )}
      {unscanned && (
        <ConfirmDialog
          title={t("handover.unscannedTitle")}
          confirmLabel={t("handover.unscannedConfirm")}
          cancelLabel={t("handover.unscannedCancel")}
          busy={state.busy}
          onConfirm={props.onConfirmUnscanned}
          onCancel={props.onCancelConfirm}
        >
          <p>{t("handover.unscannedText")}</p>
          <ul className="mt-3 max-h-64 overflow-y-auto" tabIndex={0} data-testid="unscanned">
            {unscanned.map((parcel) => (
              <li key={parcel.trackingNumber} className="terminal-code">
                {parcel.trackingNumber}
              </li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
    </TerminalScreen>
  );
}

/** Takes the focus when it appears, so Enter opens the document without a mouse. */
function ProtocolLink({ url }: { url: string }) {
  const { t } = useI18n();
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <p>
      <a
        ref={ref}
        href={url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-h-14 items-center rounded-[4px] bg-t-select px-6 text-xl font-bold text-white"
      >
        {t("handover.protocol")}
      </a>
    </p>
  );
}
