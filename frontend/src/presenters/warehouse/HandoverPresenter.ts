import type { AudioFeedbackPort } from "../../models/audioFeedback";
import { CARRIERS, type CarrierCode, type Parcel } from "../../models/dto";
import type { Shortcut } from "../../models/warehouseKeyboard";
import type { HandoverModel } from "../../models/warehouseRepositories";
import { RequestGate } from "../async";
import { toErrorMessage } from "../errors";
import { formatMoney, formatWeight } from "../formatting";
import { INITIAL_TERMINAL, step, TerminalPresenter, type TerminalState } from "./TerminalPresenter";

export interface ParcelRow {
  trackingNumber: string;
  orderNumber: string;
  weight: string;
  cod: string;
  isScanned: boolean;
}

export interface HandoverState extends TerminalState {
  carriers: readonly CarrierCode[];
  carrier: CarrierCode | null;
  loading: boolean;
  parcels: ParcelRow[];
  scannedCount: number;
  canConfirm: boolean;
  /** Parcels that would stay behind, while the warning about them is open. */
  unscanned: ParcelRow[] | null;
  result: { count: number; protocolUrl: string } | null;
}

/** UC-04 */
export class HandoverPresenter extends TerminalPresenter<HandoverState> {
  private readonly listGate = new RequestGate();
  private parcels: Parcel[] = [];
  /** Kept per carrier, so looking at another carrier does not lose the scans. */
  private readonly scanned = new Map<CarrierCode, Set<string>>();

  public constructor(
    private readonly model: HandoverModel,
    audio: AudioFeedbackPort,
  ) {
    super(
      {
        ...INITIAL_TERMINAL,
        carriers: CARRIERS,
        carrier: null,
        loading: false,
        parcels: [],
        scannedCount: 0,
        canConfirm: false,
        unscanned: null,
        result: null,
      },
      audio,
    );
  }

  public start(): void {
    this.beginRun();
    if (this.getState().carrier !== null) void this.reload();
  }

  public override stop(): void {
    this.listGate.close();
    super.stop();
  }

  public async selectCarrier(carrier: CarrierCode): Promise<void> {
    if (this.isDialogOpen() || this.getState().busy) return;
    if (carrier === this.getState().carrier) return;
    this.parcels = [];
    this.setState({ carrier, banner: null, result: null });
    this.show();
    await this.reload();
  }

  /** F2: closes the finished handover and loads the parcels that are ready now. */
  public async reload(): Promise<void> {
    const { carrier } = this.getState();
    if (carrier === null || this.isDialogOpen()) return;
    const isCurrent = this.listGate.open();
    this.setState({ loading: true, result: null });
    try {
      const parcels = await this.model.parcels(carrier);
      if (!isCurrent()) return;
      this.setParcels(carrier, parcels);
      this.setState({ loading: false });
    } catch (error) {
      if (!isCurrent()) return;
      this.setState({ loading: false });
      this.signalError(toErrorMessage(error));
    }
  }

  public async confirm(): Promise<void> {
    const { carrier } = this.getState();
    if (this.isDialogOpen()) return;
    if (carrier === null) {
      this.signalError({ key: "handover.carrierFirst" });
      return;
    }
    if (this.scannedOf(carrier).size === 0) {
      this.signalError({ key: "handover.nothingScanned" });
      return;
    }
    await this.command(async (isCurrent) => {
      // A label may have been printed since the list was loaded.
      const parcels = await this.model.parcels(carrier);
      if (!isCurrent()) return;
      this.listGate.close();
      this.setParcels(carrier, parcels);
      this.setState({ loading: false });
      const unscanned = this.getState().parcels.filter((parcel) => !parcel.isScanned);
      if (this.scannedOf(carrier).size === 0) {
        this.signalError({ key: "handover.nothingScanned" });
      } else if (unscanned.length > 0) {
        this.signalError({ key: "handover.unscannedBanner", params: { count: unscanned.length } });
        this.setState({ unscanned });
      } else {
        await this.submit(carrier, isCurrent);
      }
    });
  }

  public async confirmDespiteUnscanned(): Promise<void> {
    const { carrier } = this.getState();
    if (carrier === null || !this.isDialogOpen()) return;
    await this.command(async (isCurrent) => {
      try {
        await this.submit(carrier, isCurrent);
      } finally {
        if (isCurrent()) this.cancelConfirm();
      }
    });
  }

  public cancelConfirm(): void {
    this.setState({ unscanned: null });
  }

  public override primaryAction(): Promise<void> {
    return this.confirm();
  }

  protected override isDialogOpen(): boolean {
    return this.getState().unscanned !== null;
  }

  protected override handleShortcut(shortcut: Shortcut): boolean {
    switch (shortcut) {
      case "Enter":
        if (this.isDialogOpen()) return false;
        void this.confirm();
        return true;
      case "F2":
        if (!this.getState().busy) void this.reload();
        return true;
      case "F9":
        void this.confirmDespiteUnscanned();
        return true;
      case "Escape":
        if (!this.isDialogOpen()) return false;
        this.cancelConfirm();
        return true;
      case "ArrowUp":
      case "ArrowDown": {
        const next = step(CARRIERS, this.getState().carrier, shortcut === "ArrowDown" ? 1 : -1);
        if (next !== null) void this.selectCarrier(next);
        return true;
      }
      default:
        return false;
    }
  }

  protected override async handleCode(code: string): Promise<void> {
    const { carrier } = this.getState();
    if (carrier === null) {
      this.signalError({ key: "handover.carrierFirst" });
      return;
    }
    await this.enqueue(
      async (isCurrent) => {
        if (this.scannedOf(carrier).has(code)) {
          this.signalError({ key: "handover.alreadyScanned", params: { code } });
          return;
        }
        const parcel = await this.model.scan(carrier, code);
        if (!isCurrent()) return;
        this.scannedOf(carrier).add(parcel.trackingNumber);
        if (this.getState().carrier !== carrier) return;
        if (!this.parcels.some((item) => item.trackingNumber === parcel.trackingNumber)) {
          this.parcels = [...this.parcels, parcel];
        }
        this.setState({ result: null });
        this.show();
        this.signalSuccess();
      },
      { not_found: "handover.unknownParcel", conflict: "handover.notReady" },
    );
  }

  private async submit(carrier: CarrierCode, isCurrent: () => boolean): Promise<void> {
    const { protocolId, count } = await this.model.confirm(carrier, [...this.scannedOf(carrier)]);
    if (!isCurrent()) return;
    const handedOver = this.scannedOf(carrier);
    this.parcels = this.parcels.filter((parcel) => !handedOver.has(parcel.trackingNumber));
    this.scanned.delete(carrier);
    this.show();
    // Both at once: the link cannot take the focus while the dialog is open.
    this.setState({ result: { count, protocolUrl: this.model.protocolUrl(protocolId) }, unscanned: null });
    this.signalSuccess({ key: "handover.done", params: { count } });
  }

  private scannedOf(carrier: CarrierCode): Set<string> {
    let numbers = this.scanned.get(carrier);
    if (!numbers) {
      numbers = new Set();
      this.scanned.set(carrier, numbers);
    }
    return numbers;
  }

  private setParcels(carrier: CarrierCode, parcels: Parcel[]): void {
    this.parcels = parcels;
    // Somebody else may have handed a scanned parcel over.
    const ready = new Set(parcels.map((parcel) => parcel.trackingNumber));
    for (const number of this.scannedOf(carrier)) if (!ready.has(number)) this.scannedOf(carrier).delete(number);
    this.show();
  }

  private show(): void {
    const { carrier } = this.getState();
    const scanned = carrier === null ? new Set<string>() : this.scannedOf(carrier);
    this.setState({
      scannedCount: scanned.size,
      canConfirm: scanned.size > 0,
      parcels: this.parcels.map((parcel) => ({
        trackingNumber: parcel.trackingNumber,
        orderNumber: parcel.orderNumber,
        weight: parcel.weightG === null ? "–" : formatWeight(parcel.weightG),
        cod: parcel.codAmount === null ? "–" : formatMoney(parcel.codAmount),
        isScanned: scanned.has(parcel.trackingNumber),
      })),
    });
  }
}
