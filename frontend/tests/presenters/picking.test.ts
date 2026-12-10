import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translate } from "../../src/i18n";
import { ApiError } from "../../src/models/apiClient";
import type { PickingItem, PickingOrder } from "../../src/models/dto";
import type { PickingModel } from "../../src/models/warehouseRepositories";
import { isEan13, PickingPresenter, sortByLocation } from "../../src/presenters/warehouse/PickingPresenter";
import { defer, EAN_A, EAN_B, pickingItem, RecordingAudio, settle } from "../support/fixtures";

/** The picking queue with the server's own checks. */
class FakePicking implements PickingModel {
  public completed: string[] = [];
  public missing: string[] = [];
  public scans: string[] = [];

  public constructor(public orders: PickingOrder[]) {}

  public next(after?: string): Promise<PickingOrder | null> {
    const index = after === undefined ? 0 : this.orders.findIndex((order) => order.orderId === after) + 1;
    return Promise.resolve(this.orders[index] ?? null);
  }

  public scan(orderId: string, ean: string): Promise<PickingOrder> {
    this.scans.push(ean);
    const order = this.orders.find((item) => item.orderId === orderId);
    const item = order?.items.find((candidate) => candidate.ean === ean);
    if (!order || !item) return Promise.reject(new ApiError("wrong_ean", 409));
    if (item.scannedQuantity >= item.quantity) return Promise.reject(new ApiError("quantity_exceeded", 409));
    const items = order.items.map((candidate) =>
      candidate === item ? { ...item, scannedQuantity: item.scannedQuantity + 1 } : candidate,
    );
    const updated = { ...order, items };
    this.orders = this.orders.map((candidate) => (candidate === order ? updated : candidate));
    return Promise.resolve(updated);
  }

  public complete(orderId: string): Promise<void> {
    this.completed.push(orderId);
    return this.remove(orderId);
  }

  public reportMissing(orderId: string, itemId: string): Promise<void> {
    this.missing.push(itemId);
    return this.remove(orderId);
  }

  private remove(orderId: string): Promise<void> {
    this.orders = this.orders.filter((order) => order.orderId !== orderId);
    return Promise.resolve();
  }
}

function order(id: string, items: PickingItem[] = [pickingItem()]): PickingOrder {
  return {
    orderId: id,
    orderNumber: `2026-${id}`,
    createdAt: "2026-12-10T08:00:00Z",
    isLimitedDrop: false,
    waitingCount: 1,
    items,
  };
}

async function open(...orders: PickingOrder[]) {
  const model = new FakePicking(orders);
  const audio = new RecordingAudio();
  const presenter = new PickingPresenter(model, audio);
  presenter.start();
  await vi.advanceTimersByTimeAsync(0);
  const counts = () => presenter.getState().order?.rows.map((row) => row.count);
  return { model, audio, presenter, counts };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("PickingPresenter", () => {
  it("AC-23.1: lists A-01 before C-02 with quantities, whatever order the server sends", async () => {
    const { presenter } = await open(
      order("1", [
        pickingItem({ id: "c", location: "C-02", quantity: 1, ean: EAN_B }),
        pickingItem({ id: "a", location: "A-01", quantity: 2 }),
      ]),
    );
    expect(presenter.getState().order?.rows.map((row) => [row.location, row.count])).toEqual([
      ["A-01", "0/2"],
      ["C-02", "0/1"],
    ]);
    const shelves = ["A-10", "B-01", "A-2"].map((location) => pickingItem({ location }));
    expect(sortByLocation(shelves).map((item) => item.location)).toEqual(["A-2", "A-10", "B-01"]);
  });

  it("AC-24.1: a wrong product sounds and flashes an error and the count stays 0/2", async () => {
    const { model, audio, presenter, counts } = await open(order("1"));
    await presenter.submitCode(EAN_B);
    expect(audio.played).toEqual(["error"]);
    expect(presenter.getState()).toMatchObject({
      feedback: { kind: "error" },
      banner: { kind: "error", message: { key: "error.wrong_ean" } },
    });
    expect(translate("cs", "error.wrong_ean")).toContain("Nesprávné zboží");
    expect(counts()).toEqual(["0/2"]);
    expect(model.scans).toEqual([]);
  });

  it("AC-24.2: a third piece is refused as exceeded quantity and the count stays 2/2", async () => {
    const { audio, presenter, counts } = await open(order("1"));
    // Three scans in a row, faster than the server answers.
    presenter.onScan(EAN_A);
    presenter.onScan(EAN_A);
    await presenter.submitCode(EAN_A);
    expect(audio.played).toEqual(["success", "success", "error"]);
    expect(presenter.getState().banner?.message.key).toBe("error.quantity_exceeded");
    expect(counts()).toEqual(["2/2"]);
  });

  it("AC-24.1: reports an error from the server the same way", async () => {
    const { model, audio, presenter, counts } = await open(order("1"));
    vi.spyOn(model, "scan").mockRejectedValueOnce(new ApiError("wrong_ean", 409));
    await presenter.submitCode(EAN_A);
    expect(audio.played).toEqual(["error"]);
    expect(presenter.getState().banner?.message.key).toBe("error.wrong_ean");
    expect(counts()).toEqual(["0/2"]);
  });

  it("completes only a fully scanned order and opens the next one", async () => {
    const { model, presenter } = await open(order("1"), order("2"));
    await presenter.submitCode(EAN_A);
    expect(presenter.getState().canComplete).toBe(false);
    await presenter.complete();
    expect(model.completed).toEqual([]);
    expect(presenter.getState().banner?.message.key).toBe("picking.incomplete");

    await presenter.submitCode(EAN_A);
    expect(presenter.getState().canComplete).toBe(true);
    expect(presenter.onShortcut("Enter")).toBe(true);
    await settle();
    expect(model.completed).toEqual(["1"]);
    expect(presenter.getState()).toMatchObject({
      order: { orderNumber: "2026-2" },
      lastCompleted: { orderNumber: "2026-1", packingPath: "/warehouse/packing?order=2026-1" },
      banner: { kind: "success" },
    });
  });

  it("NFR-09: works with the keyboard alone, including the manual code", async () => {
    const { presenter, counts } = await open(order("1"));
    presenter.onShortcut("F6");
    expect(presenter.getState().manualFocusRequest).toBe(1);
    for (let i = 0; i < 2; i += 1) {
      presenter.setManualCode(` ${EAN_A} `);
      await presenter.submitManualCode();
    }
    expect(counts()).toEqual(["2/2"]);
    expect(presenter.getState().manualCode).toBe("");
    // Enter in the empty field completes the order.
    await presenter.submitManualCode();
    expect(presenter.getState().order).toBeNull();
  });

  it("AC-37.1: F8 asks about the selected item, and after F9 the order leaves the list", async () => {
    const items = [pickingItem(), pickingItem({ id: "b", ean: EAN_B, location: "B-01", sku: "HOODIE" })];
    const { model, presenter } = await open(order("1", items), order("2"));
    presenter.onShortcut("ArrowDown");
    presenter.onShortcut("F8");
    expect(presenter.getState().missing).toMatchObject({ sku: "HOODIE", location: "B-01" });

    presenter.onShortcut("Escape");
    expect(presenter.getState().missing).toBeNull();
    expect(model.missing).toEqual([]);

    presenter.onShortcut("F8");
    await presenter.submitCode(EAN_A);
    expect(presenter.getState().banner?.message.key).toBe("terminal.dialogOpen");
    expect(model.scans).toEqual([]);

    presenter.onShortcut("F9");
    await settle();
    expect(model.missing).toEqual(["b"]);
    expect(presenter.getState()).toMatchObject({ missing: null, order: { orderNumber: "2026-2" } });
  });

  it("F2 moves on to the following order and starts over after the last one", async () => {
    const { presenter } = await open(order("1"), order("2"));
    await presenter.next();
    expect(presenter.getState().order?.orderNumber).toBe("2026-2");
    await presenter.next();
    expect(presenter.getState().order?.orderNumber).toBe("2026-1");
  });

  it("says so when F2 finds no other order", async () => {
    const { presenter } = await open(order("1"));
    await presenter.next();
    expect(presenter.getState()).toMatchObject({
      order: { orderNumber: "2026-1" },
      banner: { kind: "info", message: { key: "picking.noOther" } },
    });
  });

  it("does not count a scan for an order that was replaced meanwhile", async () => {
    const { model, presenter, counts } = await open(order("1"), order("2"));
    const moving = presenter.next();
    const scanning = presenter.submitCode(EAN_A);
    await Promise.all([moving, scanning]);
    expect(presenter.getState().banner?.message.key).toBe("picking.orderChanged");
    expect(model.scans).toEqual([]);
    expect(counts()).toEqual(["0/2"]);
  });

  it("loads new work by itself when the queue was empty", async () => {
    const { model, presenter } = await open();
    expect(presenter.getState()).toMatchObject({ loading: false, order: null });
    model.orders = [order("7")];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(presenter.getState().order?.orderNumber).toBe("2026-7");
  });

  it("works after a dispose and a new start, and ignores the first answer", async () => {
    const model = new FakePicking([order("1")]);
    const slow = defer<PickingOrder | null>();
    vi.spyOn(model, "next").mockReturnValueOnce(slow.promise);
    const presenter = new PickingPresenter(model, new RecordingAudio());
    presenter.start();
    await settle();
    presenter.dispose();
    presenter.stop();
    presenter.start();
    await settle();
    slow.resolve(order("stale"));
    await settle();
    expect(presenter.getState()).toMatchObject({ busy: false, order: { orderNumber: "2026-1" } });
  });

  it("makes no sound after the screen was left", async () => {
    const { model, audio, presenter } = await open(order("1"));
    const slow = defer<PickingOrder>();
    vi.spyOn(model, "scan").mockReturnValueOnce(slow.promise);
    const scanning = presenter.submitCode(EAN_A);
    await settle();
    presenter.stop();
    slow.reject(new ApiError("network", 0));
    await scanning;
    expect(audio.played).toEqual([]);
  });

  it("checks the EAN-13 check digit", async () => {
    expect([EAN_A, EAN_B, "8594001000011", "859400100001", "2026-000001"].map(isEan13)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    const { presenter } = await open(order("1"));
    await presenter.submitCode("2026-000001");
    expect(presenter.getState().banner?.message.key).toBe("picking.notAnEan");
  });
});
