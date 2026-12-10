import type { Message } from "../../i18n";
import type { AudioFeedbackPort } from "../../models/audioFeedback";
import { type LabelState, PACKAGING_TYPES, type PackagingType, type PackingOrder } from "../../models/dto";
import type { Shortcut } from "../../models/warehouseKeyboard";
import type { PackingModel } from "../../models/warehouseRepositories";
import { Poller } from "../async";
import { hasCode } from "../errors";
import { formatPercent, formatWeight } from "../formatting";
import { INITIAL_TERMINAL, step, TerminalPresenter, type TerminalState } from "./TerminalPresenter";

export const LABEL_POLL_MS = 2_000;
/** The limit of the API. */
const MAX_WEIGHT_G = 100_000;

export interface PackingState extends TerminalState {
  order: {
    orderNumber: string;
    carrierCode: string;
    expectedWeight: string;
    trackingNumber: string | null;
    labelState: LabelState;
    packedAs: { packaging: string; weight: string } | null;
    items: { sku: string; name: string; quantity: number }[];
  } | null;
  packagingTypes: readonly PackagingType[];
  canPack: boolean;
  canReprint: boolean;
  packaging: PackagingType | null;
  packagingError: Message | null;
  weight: string;
  weightError: Message | null;
  /** Goes up whenever the weight field should take the focus. */
  weightFocusRequest: number;
  deviation: Message | null;
}

/** UC-03 */
export class PackingPresenter extends TerminalPresenter<PackingState> {
  private readonly labelPoller = new Poller(() => this.refreshLabel(), LABEL_POLL_MS);
  private order: PackingOrder | null = null;

  public constructor(
    private readonly model: PackingModel,
    audio: AudioFeedbackPort,
    private readonly initialOrderNumber: string | null = null,
  ) {
    super(
      {
        ...INITIAL_TERMINAL,
        order: null,
        packagingTypes: PACKAGING_TYPES,
        canPack: false,
        canReprint: false,
        packaging: null,
        packagingError: null,
        weight: "",
        weightError: null,
        weightFocusRequest: 0,
        deviation: null,
      },
      audio,
    );
  }

  public start(): void {
    this.beginRun();
    if (this.order === null && this.initialOrderNumber !== null) void this.submitCode(this.initialOrderNumber);
    else if (isLabelPending(this.order)) this.labelPoller.start();
  }

  public override stop(): void {
    this.labelPoller.stop();
    super.stop();
  }

  /** F2: puts this order aside, for example in the holding zone, and waits for the next scan. */
  public next(): void {
    if (this.isDialogOpen() || this.getState().busy) return;
    this.labelPoller.stop();
    this.order = null;
    this.setState({ order: null, canPack: false, canReprint: false, banner: null });
    this.clearForm();
  }

  public selectPackaging(packaging: PackagingType): void {
    this.setState({ packaging, packagingError: null });
  }

  public setWeight(weight: string): void {
    this.setState({ weight, weightError: null });
  }

  public async pack(): Promise<void> {
    const { order } = this;
    const { canPack, packaging, weight } = this.getState();
    if (order === null || !canPack || this.isDialogOpen()) return;
    const weightG = parseWeight(weight);
    if (packaging === null || weightG === null) {
      this.setState({
        packagingError: packaging === null ? { key: "packing.packagingRequired" } : null,
        weightError: weightG === null ? { key: "packing.weightInvalid" } : null,
      });
      this.signalError({ key: "packing.formIncomplete" });
      return;
    }
    if (deviates(weightG, order.expectedWeightG)) {
      this.warnAboutDeviation(weightG, order.expectedWeightG);
      return;
    }
    await this.save(order.orderId, packaging, weightG, false);
  }

  public async confirmDeviation(): Promise<void> {
    const { order } = this;
    const { deviation, packaging, weight } = this.getState();
    const weightG = parseWeight(weight);
    if (order === null || deviation === null || packaging === null || weightG === null) return;
    await this.save(order.orderId, packaging, weightG, true);
  }

  public correctWeight(): void {
    this.setState({ deviation: null, weightFocusRequest: this.getState().weightFocusRequest + 1 });
  }

  public async reprint(): Promise<void> {
    const { order } = this;
    if (order === null || !this.getState().canReprint) return;
    await this.command(async (isCurrent) => {
      const updated = await this.model.reprint(order.orderId);
      if (!isCurrent()) return;
      this.show(updated);
      this.inform({ key: "packing.reprintSent" });
    });
  }

  public override async primaryAction(): Promise<void> {
    if (this.order === null) this.signalError({ key: "packing.scanFirst" });
    else await this.pack();
  }

  protected override isDialogOpen(): boolean {
    return this.getState().deviation !== null;
  }

  protected override handleShortcut(shortcut: Shortcut): boolean {
    switch (shortcut) {
      case "Enter":
        if (this.isDialogOpen()) return false;
        void this.primaryAction();
        return true;
      case "F2":
        this.next();
        return true;
      case "F4":
        void this.reprint();
        return true;
      case "F9":
        void this.confirmDeviation();
        return true;
      case "Escape":
        if (!this.isDialogOpen()) return false;
        this.correctWeight();
        return true;
      case "ArrowUp":
      case "ArrowDown": {
        const { canPack, packaging } = this.getState();
        if (!canPack || this.isDialogOpen()) return false;
        const next = step(PACKAGING_TYPES, packaging, shortcut === "ArrowDown" ? 1 : -1);
        if (next !== null) this.selectPackaging(next);
        return true;
      }
      default:
        return false;
    }
  }

  protected override handleCode(code: string): Promise<void> {
    return this.enqueue(
      async (isCurrent) => {
        const order = await this.model.load(code);
        if (!isCurrent()) return;
        this.clearForm();
        this.show(order);
        if (this.getState().canPack) {
          this.signalSuccess();
          this.setState({ weightFocusRequest: this.getState().weightFocusRequest + 1 });
        } else if (order.labelState === "NOT_PACKED") {
          this.signalError({ key: "packing.notPicked" });
        } else {
          this.signalSuccess({ key: "packing.alreadyPacked" });
        }
      },
      { not_found: "packing.notFound" },
    );
  }

  private async save(orderId: string, packagingType: PackagingType, weightG: number, confirmDeviation: boolean) {
    await this.command(async (isCurrent) => {
      try {
        const updated = await this.model.pack(orderId, { packagingType, weightG, confirmDeviation });
        if (!isCurrent()) return;
        this.setState({ deviation: null });
        this.show(updated);
        this.signalSuccess({ key: "packing.saved", params: { order: updated.orderNumber } });
      } catch (error) {
        if (!isCurrent()) return;
        if (hasCode(error, "weight_deviation") && this.order !== null) {
          this.warnAboutDeviation(weightG, this.order.expectedWeightG);
          return;
        }
        this.setState({ deviation: null });
        throw error;
      }
    });
  }

  private warnAboutDeviation(weightG: number, expectedG: number): void {
    const deviation: Message = {
      key: weightG > expectedG ? "packing.deviationAbove" : "packing.deviationBelow",
      params: {
        percent: formatPercent(deviationPercent(weightG, expectedG)),
        entered: formatWeight(weightG),
        expected: formatWeight(expectedG),
      },
    };
    this.signalError({ key: "packing.deviationBanner" });
    this.setState({ deviation });
  }

  private async refreshLabel(): Promise<void> {
    const { order } = this;
    if (order === null) return;
    await this.enqueue(async (isCurrent) => {
      // A failed poll is tried again in two seconds, the label state on screen still holds.
      const updated = await this.model.load(order.orderNumber).catch(() => null);
      if (updated === null || !isCurrent() || this.order?.orderId !== updated.orderId) return;
      const changed = updated.labelState !== this.order.labelState;
      this.show(updated);
      if (changed && updated.labelState === "PRINTED") this.signalSuccess({ key: "packing.labelPrinted" });
      if (changed && updated.labelState === "PRINT_FAILED") this.signalError({ key: "packing.labelFailed" });
    });
  }

  private clearForm(): void {
    this.setState({ packaging: null, packagingError: null, weight: "", weightError: null, deviation: null });
  }

  private show(order: PackingOrder): void {
    const wasPending = isLabelPending(this.order);
    this.order = order;
    const { packagingType, weightG, labelState } = order;
    this.setState({
      canPack: labelState === "NOT_PACKED" && order.orderStatus === "VYCHYSTANO",
      canReprint: labelState === "PRINTED" || labelState === "PRINT_FAILED",
      order: {
        orderNumber: order.orderNumber,
        carrierCode: order.carrierCode,
        expectedWeight: formatWeight(order.expectedWeightG),
        trackingNumber: order.trackingNumber,
        labelState,
        packedAs:
          packagingType === null || weightG === null
            ? null
            : { packaging: packagingType, weight: formatWeight(weightG) },
        items: order.items,
      },
    });
    if (!isLabelPending(order)) this.labelPoller.stop();
    else if (!wasPending) this.labelPoller.start();
  }
}

function isLabelPending(order: PackingOrder | null): boolean {
  return order?.labelState === "WAITING_FOR_LABEL" || order?.labelState === "PRINTING";
}

export function parseWeight(input: string): number | null {
  const compact = input.replace(/\s/g, "");
  if (!/^\d+$/.test(compact)) return null;
  const grams = Number(compact);
  return grams > 0 && grams <= MAX_WEIGHT_G ? grams : null;
}

/** More than 20 % off (FR-25), in whole numbers so that exactly 20 % passes. */
export function deviates(enteredG: number, expectedG: number): boolean {
  return Math.abs(enteredG - expectedG) * 100 > expectedG * 20;
}

/** Rounded up to one decimal, so a deviation over the limit never reads as 20 %. */
export function deviationPercent(enteredG: number, expectedG: number): number {
  return expectedG === 0 ? 100 : Math.ceil((Math.abs(enteredG - expectedG) * 1000) / expectedG) / 10;
}
