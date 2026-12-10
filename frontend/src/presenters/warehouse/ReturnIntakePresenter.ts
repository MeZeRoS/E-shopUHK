import type { AudioFeedbackPort } from "../../models/audioFeedback";
import type { ReturnOrder } from "../../models/dto";
import type { Shortcut } from "../../models/warehouseKeyboard";
import type { ReturnsModel } from "../../models/warehouseRepositories";
import { Poller, RequestGate } from "../async";
import { toErrorMessage } from "../errors";
import { INITIAL_TERMINAL, step, TerminalPresenter, type TerminalState } from "./TerminalPresenter";

const QUEUE_REFRESH_MS = 15_000;

export interface ReturnQueueRow {
  orderId: string;
  orderNumber: string;
  trackingNumber: string;
  paymentMethod: string;
  pieces: number;
  isSelected: boolean;
}

export interface ReturnItemRow {
  id: string;
  sku: string;
  ean: string;
  name: string;
  quantity: number;
  undamaged: number;
  damaged: number;
  isSelected: boolean;
}

export interface ReturnIntakeState extends TerminalState {
  loading: boolean;
  queue: ReturnQueueRow[];
  current: {
    orderNumber: string;
    trackingNumber: string;
    paymentMethod: string;
    items: ReturnItemRow[];
    damagedTotal: number;
  } | null;
  /** The parcel is here before the carrier reported its return (UC-05 alt 2a). */
  intake: { orderNumber: string } | null;
}

/** UC-05 */
export class ReturnIntakePresenter extends TerminalPresenter<ReturnIntakeState> {
  private readonly queueGate = new RequestGate();
  private readonly poller = new Poller(() => this.refreshQueue(), QUEUE_REFRESH_MS);
  private queued: ReturnOrder[] = [];
  private selectedOrderId: string | null = null;
  private current: ReturnOrder | null = null;
  private selectedItemId: string | null = null;
  private damaged: Record<string, number> = {};
  private awaitingIntake: ReturnOrder | null = null;

  public constructor(
    private readonly model: ReturnsModel,
    audio: AudioFeedbackPort,
  ) {
    super({ ...INITIAL_TERMINAL, loading: true, queue: [], current: null, intake: null }, audio);
  }

  public start(): void {
    this.beginRun();
    void this.refreshQueue(true);
    this.poller.start();
  }

  public override stop(): void {
    this.poller.stop();
    this.queueGate.close();
    super.stop();
  }

  public openFromQueue(orderId: string): void {
    const order = this.queued.find((item) => item.orderId === orderId);
    if (order && !this.isDialogOpen() && !this.getState().busy) this.open(order);
  }

  /** Esc: puts the return back without saving anything. */
  public close(): void {
    this.current = null;
    this.setState({ banner: null });
    this.show();
  }

  /** F2: opens the next return in the queue. */
  public async next(): Promise<void> {
    if (this.isDialogOpen() || this.getState().busy) return;
    if (this.hasUnsavedCounts()) {
      this.signalError({ key: "returns.finishFirst" });
      return;
    }
    await this.refreshQueue(true);
    const ids = this.queued.map((item) => item.orderId);
    const following = this.queued[ids.indexOf(this.current?.orderId ?? "") + 1] ?? this.queued[0];
    if (following) this.open(following);
    else if (this.getState().banner?.kind !== "error") this.inform({ key: "returns.empty" });
  }

  /** The two counts always add up to the quantity. */
  public setDamaged(itemId: string, damaged: number): void {
    const item = this.current?.items.find((candidate) => candidate.id === itemId);
    if (!item) return;
    this.damaged = { ...this.damaged, [itemId]: Math.min(item.quantity, Math.max(0, damaged)) };
    this.selectedItemId = itemId;
    this.show();
  }

  public async finish(): Promise<void> {
    const { current } = this;
    if (current === null || this.isDialogOpen()) return;
    const items = current.items.map((item) => {
      const damaged = this.damaged[item.id] ?? 0;
      return { itemId: item.id, undamaged: item.quantity - damaged, damaged };
    });
    await this.command(async (isCurrent) => {
      await this.model.inspect(current.orderId, items);
      if (!isCurrent()) return;
      this.current = null;
      this.queued = this.queued.filter((item) => item.orderId !== current.orderId);
      this.show();
      this.signalSuccess({ key: "returns.finished", params: { order: current.orderNumber } });
      await this.refreshQueue();
    });
  }

  public async confirmIntake(): Promise<void> {
    const { awaitingIntake } = this;
    if (awaitingIntake === null) return;
    await this.command(async (isCurrent) => {
      try {
        const order = await this.model.manualIntake(awaitingIntake.orderId);
        if (!isCurrent()) return;
        this.open(order);
        this.signalSuccess({ key: "returns.intakeDone", params: { order: order.orderNumber } });
      } finally {
        if (isCurrent()) this.cancelIntake();
      }
    });
  }

  public cancelIntake(): void {
    this.awaitingIntake = null;
    this.setState({ intake: null });
  }

  public override async primaryAction(): Promise<void> {
    if (this.current !== null) await this.finish();
    else if (this.selectedOrderId !== null) this.openFromQueue(this.selectedOrderId);
    else this.inform({ key: "returns.empty" });
  }

  protected override isDialogOpen(): boolean {
    return this.awaitingIntake !== null;
  }

  protected override handleShortcut(shortcut: Shortcut): boolean {
    switch (shortcut) {
      case "Enter":
        if (this.isDialogOpen()) return false;
        void this.primaryAction();
        return true;
      case "F2":
        void this.next();
        return true;
      case "F9":
        void this.confirmIntake();
        return true;
      case "Escape":
        if (this.isDialogOpen()) this.cancelIntake();
        else if (this.current !== null && !this.getState().busy) this.close();
        else return false;
        return true;
      case "ArrowUp":
      case "ArrowDown":
        if (this.isDialogOpen()) return false;
        this.moveSelection(shortcut === "ArrowDown" ? 1 : -1);
        return true;
      case "ArrowLeft":
      case "ArrowRight": {
        if (this.selectedItemId === null || this.current === null || this.isDialogOpen()) return false;
        const damaged = this.damaged[this.selectedItemId] ?? 0;
        this.setDamaged(this.selectedItemId, damaged + (shortcut === "ArrowRight" ? 1 : -1));
        return true;
      }
      default:
        return false;
    }
  }

  protected override async handleCode(code: string): Promise<void> {
    const item = this.current?.items.find((candidate) => candidate.ean === code);
    if (item) {
      this.selectedItemId = item.id;
      this.show();
      this.signalSuccess();
      return;
    }
    await this.enqueue(
      async (isCurrent) => {
        if (this.hasUnsavedCounts()) {
          this.signalError({ key: "returns.finishFirst" });
          return;
        }
        const order = await this.model.scan(code);
        if (!isCurrent()) return;
        if (order.needsManualIntake) {
          this.awaitingIntake = order;
          this.signalError({ key: "returns.intakeBanner" });
          this.setState({ intake: { orderNumber: order.orderNumber } });
        } else if (order.orderStatus !== "VRACENA") {
          this.signalError({ key: "returns.notReturned" });
        } else {
          this.open(order);
          this.signalSuccess();
        }
      },
      { not_found: "returns.unknownParcel" },
    );
  }

  private hasUnsavedCounts(): boolean {
    return this.current !== null && Object.values(this.damaged).some((count) => count > 0);
  }

  private moveSelection(delta: 1 | -1): void {
    if (this.current === null) {
      this.selectedOrderId = step(this.queued.map((order) => order.orderId), this.selectedOrderId, delta);
    } else {
      this.selectedItemId = step(this.current.items.map((item) => item.id), this.selectedItemId, delta);
    }
    this.show();
  }

  private open(order: ReturnOrder): void {
    this.current = order;
    this.selectedItemId = order.items[0]?.id ?? null;
    this.damaged = {};
    this.setState({ banner: null });
    this.show();
  }

  /** The regular refresh is silent when it fails, the requested one is not. */
  private async refreshQueue(reportErrors = false): Promise<void> {
    const isCurrent = this.queueGate.open();
    try {
      const queued = await this.model.queue();
      if (!isCurrent()) return;
      this.queued = queued;
    } catch (error) {
      if (!isCurrent()) return;
      if (reportErrors) this.signalError(toErrorMessage(error));
    }
    this.setState({ loading: false });
    this.show();
  }

  private show(): void {
    const { current } = this;
    if (!this.queued.some((order) => order.orderId === this.selectedOrderId)) {
      this.selectedOrderId = this.queued[0]?.orderId ?? null;
    }
    const items = (current?.items ?? []).map((item): ReturnItemRow => {
      const damaged = this.damaged[item.id] ?? 0;
      return { ...item, damaged, undamaged: item.quantity - damaged, isSelected: item.id === this.selectedItemId };
    });
    this.setState({
      queue: this.queued.map((order) => ({
        orderId: order.orderId,
        orderNumber: order.orderNumber,
        trackingNumber: order.trackingNumber ?? "–",
        paymentMethod: order.paymentMethod,
        pieces: order.items.reduce((total, item) => total + item.quantity, 0),
        isSelected: order.orderId === this.selectedOrderId,
      })),
      current: current && {
        orderNumber: current.orderNumber,
        trackingNumber: current.trackingNumber ?? "–",
        paymentMethod: current.paymentMethod,
        items,
        damagedTotal: items.reduce((total, item) => total + item.damaged, 0),
      },
    });
  }
}
