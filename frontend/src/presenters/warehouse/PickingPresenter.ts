import type { AudioFeedbackPort } from "../../models/audioFeedback";
import type { PickingItem, PickingOrder } from "../../models/dto";
import type { Shortcut } from "../../models/warehouseKeyboard";
import type { PickingModel } from "../../models/warehouseRepositories";
import type { Message } from "../../i18n";
import { Poller } from "../async";
import { formatDateTime } from "../formatting";
import { INITIAL_TERMINAL, step, TerminalPresenter, type TerminalState } from "./TerminalPresenter";

const IDLE_REFRESH_MS = 5_000;

export interface PickingRow {
  id: string;
  location: string;
  sku: string;
  ean: string;
  name: string;
  /** `1/2` */
  count: string;
  isDone: boolean;
  isSelected: boolean;
}

export interface PickingState extends TerminalState {
  loading: boolean;
  order: {
    orderNumber: string;
    createdAt: string;
    isLimitedDrop: boolean;
    waitingCount: number;
    progress: string;
    rows: PickingRow[];
  } | null;
  canComplete: boolean;
  missing: { sku: string; name: string; location: string } | null;
  lastCompleted: { orderNumber: string; packingPath: string } | null;
}

/** UC-02 */
export class PickingPresenter extends TerminalPresenter<PickingState> {
  private readonly idlePoller = new Poller(() => this.lookForWork(), IDLE_REFRESH_MS);
  private order: PickingOrder | null = null;
  private selectedId: string | null = null;
  private missingId: string | null = null;

  public constructor(
    private readonly model: PickingModel,
    audio: AudioFeedbackPort,
  ) {
    super(
      { ...INITIAL_TERMINAL, loading: true, order: null, canComplete: false, missing: null, lastCompleted: null },
      audio,
    );
  }

  public start(): void {
    this.beginRun();
    void this.command((isCurrent) => this.loadOldest(isCurrent));
    this.idlePoller.start();
  }

  public override stop(): void {
    this.idlePoller.stop();
    super.stop();
  }

  /** F2: leaves the order in the queue and takes the following one. */
  public async next(): Promise<void> {
    if (this.isDialogOpen()) return;
    const currentId = this.order?.orderId;
    await this.command(async (isCurrent) => {
      let following = await this.model.next(currentId);
      if (following === null && currentId !== undefined) following = await this.model.next();
      if (!isCurrent()) return;
      const isSame = following !== null && following.orderId === currentId;
      this.setState({ banner: null });
      this.show(following);
      if (isSame) this.inform({ key: "picking.noOther" });
    });
  }

  public async complete(): Promise<void> {
    const { order } = this;
    if (order === null || this.isDialogOpen()) return;
    if (!isComplete(order)) {
      this.signalError({ key: "picking.incomplete" });
      return;
    }
    await this.command(async (isCurrent) => {
      await this.model.complete(order.orderId);
      if (!isCurrent()) return;
      const { orderNumber } = order;
      this.signalSuccess({ key: "picking.completed", params: { order: orderNumber } });
      this.setState({
        lastCompleted: { orderNumber, packingPath: `/warehouse/packing?order=${encodeURIComponent(orderNumber)}` },
      });
      await this.loadOldest(isCurrent);
    });
  }

  /** F8 asks first, because the order leaves the picking list. */
  public askMissing(): void {
    const item = this.order?.items.find((candidate) => candidate.id === this.selectedId);
    if (!item) return;
    if (isDone(item)) {
      this.signalError({ key: "picking.missingDone" });
      return;
    }
    this.missingId = item.id;
    this.setState({ missing: { sku: item.sku, name: item.name, location: item.location } });
  }

  public cancelMissing(): void {
    this.missingId = null;
    this.setState({ missing: null });
  }

  public async confirmMissing(): Promise<void> {
    const { order, missingId } = this;
    if (order === null || missingId === null) return;
    await this.command(async (isCurrent) => {
      try {
        await this.model.reportMissing(order.orderId, missingId);
      } finally {
        if (isCurrent()) this.cancelMissing();
      }
      if (!isCurrent()) return;
      this.signalSuccess({ key: "picking.missingReported", params: { order: order.orderNumber } });
      await this.loadOldest(isCurrent);
    });
  }

  public select(itemId: string): void {
    this.selectedId = itemId;
    this.show(this.order);
  }

  public override primaryAction(): Promise<void> {
    return this.order === null ? this.next() : this.complete();
  }

  protected override isDialogOpen(): boolean {
    return this.missingId !== null;
  }

  protected override handleShortcut(shortcut: Shortcut): boolean {
    switch (shortcut) {
      case "Enter":
        void this.primaryAction();
        return true;
      case "F2":
        void this.next();
        return true;
      case "F8":
        if (!this.isDialogOpen()) this.askMissing();
        return true;
      case "F9":
        void this.confirmMissing();
        return true;
      case "Escape":
        if (!this.isDialogOpen()) return false;
        this.cancelMissing();
        return true;
      case "ArrowUp":
      case "ArrowDown": {
        if (this.order === null || this.isDialogOpen()) return false;
        const ids = this.order.items.map((item) => item.id);
        this.selectedId = step(ids, this.selectedId, shortcut === "ArrowDown" ? 1 : -1);
        this.show(this.order);
        return true;
      }
      default:
        return false;
    }
  }

  protected override handleCode(code: string): Promise<void> {
    const orderId = this.order?.orderId;
    return this.enqueue(async (isCurrent) => {
      const { order } = this;
      if (order === null) {
        this.signalError({ key: "picking.noOrder" });
        return;
      }
      if (order.orderId !== orderId) {
        this.signalError({ key: "picking.orderChanged" });
        return;
      }
      const problem = checkScan(order, code);
      if (problem) {
        this.signalError(problem);
        return;
      }
      const updated = await this.model.scan(order.orderId, code);
      if (!isCurrent()) return;
      this.selectedId = updated.items.find((item) => item.ean === code && !isDone(item))?.id ?? null;
      this.show(updated);
      this.signalSuccess();
    });
  }

  private async loadOldest(isCurrent: () => boolean): Promise<void> {
    try {
      const order = await this.model.next();
      if (isCurrent()) this.show(order);
    } catch (error) {
      if (isCurrent()) this.show(null);
      throw error;
    }
  }

  /** An idle terminal picks up new work by itself. Failures are silent, F2 reports them. */
  private async lookForWork(): Promise<void> {
    if (this.order !== null || this.getState().busy) return;
    await this.enqueue(async (isCurrent) => {
      const order = await this.model.next().catch(() => null);
      if (isCurrent() && this.order === null && order !== null) this.show(order);
    });
  }

  private show(order: PickingOrder | null): void {
    this.order = order && { ...order, items: sortByLocation(order.items) };
    const items = this.order?.items ?? [];
    if (!items.some((item) => item.id === this.selectedId)) {
      this.selectedId = (items.find((item) => !isDone(item)) ?? items[0])?.id ?? null;
    }
    this.setState({
      loading: false,
      canComplete: order !== null && isComplete(order),
      order: order && {
        orderNumber: order.orderNumber,
        createdAt: formatDateTime(order.createdAt),
        isLimitedDrop: order.isLimitedDrop,
        waitingCount: order.waitingCount,
        progress: `${sum(items, "scannedQuantity")}/${sum(items, "quantity")}`,
        rows: items.map((item) => ({
          id: item.id,
          location: item.location,
          sku: item.sku,
          ean: item.ean,
          name: item.name,
          count: `${item.scannedQuantity}/${item.quantity}`,
          isDone: isDone(item),
          isSelected: item.id === this.selectedId,
        })),
      },
    });
  }
}

function isDone(item: PickingItem): boolean {
  return item.scannedQuantity >= item.quantity;
}

function isComplete(order: PickingOrder): boolean {
  return order.items.every((item) => item.scannedQuantity === item.quantity);
}

function sum(items: readonly PickingItem[], field: "quantity" | "scannedQuantity"): number {
  return items.reduce((total, item) => total + item[field], 0);
}

/** Walking order: `A-01` before `C-02`, and `A-2` before `A-10`. */
export function sortByLocation(items: readonly PickingItem[]): PickingItem[] {
  const compare = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
  return [...items].sort((a, b) => compare(a.location, b.location) || compare(a.sku, b.sku));
}

/** Catches a wrong item at once. The server checks every scan again. */
function checkScan(order: PickingOrder, code: string): Message | null {
  const matches = order.items.filter((item) => item.ean === code);
  if (matches.length === 0) return { key: isEan13(code) ? "error.wrong_ean" : "picking.notAnEan" };
  return matches.every(isDone) ? { key: "error.quantity_exceeded" } : null;
}

export function isEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  const total = [...code].reduce((acc, digit, index) => acc + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return total % 10 === 0;
}
