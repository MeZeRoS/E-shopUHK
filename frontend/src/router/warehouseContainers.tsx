import { useLayoutEffect } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { WarehouseInputHandlers } from "../models/warehouseKeyboard";
import { warehousePathFor } from "../presenters/access";
import { usePresenter } from "../presenters/usePresenter";
import { HandoverPresenter } from "../presenters/warehouse/HandoverPresenter";
import { PackingPresenter } from "../presenters/warehouse/PackingPresenter";
import { PickingPresenter } from "../presenters/warehouse/PickingPresenter";
import { ReturnIntakePresenter } from "../presenters/warehouse/ReturnIntakePresenter";
import { HandoverView } from "../views/warehouse/HandoverView";
import { PackingView } from "../views/warehouse/PackingView";
import { PickingView } from "../views/warehouse/PickingView";
import { ReturnIntakeView } from "../views/warehouse/ReturnIntakeView";
import { useServices } from "./services";

/** Runs the presenter and connects scanner and shortcuts for as long as the screen is open. */
function useTerminal(presenter: WarehouseInputHandlers & { start: () => void; stop: () => void }): void {
  const { warehouseInput } = useServices();
  const navigate = useNavigate();
  // A layout effect, so that no scan is lost between the screen appearing and the listener starting.
  useLayoutEffect(() => {
    presenter.start();
    const stopInput = warehouseInput.start({
      onScan: presenter.onScan,
      onShortcut: (shortcut) => {
        const path = warehousePathFor(shortcut);
        if (path === null) return presenter.onShortcut(shortcut);
        void navigate(path);
        return true;
      },
    });
    return () => {
      stopInput();
      presenter.stop();
    };
  }, [presenter, warehouseInput, navigate]);
}

export function PickingContainer() {
  const { picking, audio } = useServices();
  const [state, presenter] = usePresenter(() => new PickingPresenter(picking, audio));
  useTerminal(presenter);
  return (
    <PickingView
      state={state}
      onManualCode={(code) => presenter.setManualCode(code)}
      onManualSubmit={() => void presenter.submitManualCode()}
      onNext={() => void presenter.next()}
      onComplete={() => void presenter.complete()}
      onSelect={(itemId) => presenter.select(itemId)}
      onReportMissing={() => presenter.askMissing()}
      onConfirmMissing={() => void presenter.confirmMissing()}
      onCancelMissing={() => presenter.cancelMissing()}
    />
  );
}

export function PackingContainer() {
  const { packing, audio } = useServices();
  const [params] = useSearchParams();
  const [state, presenter] = usePresenter(() => new PackingPresenter(packing, audio, params.get("order")));
  useTerminal(presenter);
  return (
    <PackingView
      state={state}
      onManualCode={(code) => presenter.setManualCode(code)}
      onManualSubmit={() => void presenter.submitManualCode()}
      onNext={() => presenter.next()}
      onPackaging={(packaging) => presenter.selectPackaging(packaging)}
      onWeight={(weight) => presenter.setWeight(weight)}
      onPack={() => void presenter.pack()}
      onConfirmDeviation={() => void presenter.confirmDeviation()}
      onCorrectWeight={() => presenter.correctWeight()}
      onReprint={() => void presenter.reprint()}
    />
  );
}

export function HandoverContainer() {
  const { handover, audio } = useServices();
  const [state, presenter] = usePresenter(() => new HandoverPresenter(handover, audio));
  useTerminal(presenter);
  return (
    <HandoverView
      state={state}
      onManualCode={(code) => presenter.setManualCode(code)}
      onManualSubmit={() => void presenter.submitManualCode()}
      onCarrier={(carrier) => void presenter.selectCarrier(carrier)}
      onReload={() => void presenter.reload()}
      onConfirm={() => void presenter.confirm()}
      onConfirmUnscanned={() => void presenter.confirmDespiteUnscanned()}
      onCancelConfirm={() => presenter.cancelConfirm()}
    />
  );
}

export function ReturnIntakeContainer() {
  const { returns, audio } = useServices();
  const [state, presenter] = usePresenter(() => new ReturnIntakePresenter(returns, audio));
  useTerminal(presenter);
  return (
    <ReturnIntakeView
      state={state}
      onManualCode={(code) => presenter.setManualCode(code)}
      onManualSubmit={() => void presenter.submitManualCode()}
      onOpen={(orderId) => presenter.openFromQueue(orderId)}
      onClose={() => presenter.close()}
      onNext={() => void presenter.next()}
      onDamaged={(itemId, damaged) => presenter.setDamaged(itemId, damaged)}
      onFinish={() => void presenter.finish()}
      onConfirmIntake={() => void presenter.confirmIntake()}
      onCancelIntake={() => presenter.cancelIntake()}
    />
  );
}
