import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/models/apiClient";
import type { InspectedItem, ReturnOrder } from "../../src/models/dto";
import type { ReturnsModel } from "../../src/models/warehouseRepositories";
import { ReturnIntakePresenter } from "../../src/presenters/warehouse/ReturnIntakePresenter";
import { EAN_A, EAN_B, RecordingAudio, settle } from "../support/fixtures";

const returned = (id: string, patch: Partial<ReturnOrder> = {}): ReturnOrder => ({
  orderId: id,
  orderNumber: `2026-${id}`,
  trackingNumber: `TRACK${id}`,
  orderStatus: "VRACENA",
  paymentMethod: "DOBIRKA",
  needsManualIntake: false,
  items: [
    { id: `${id}-a`, sku: "TEE-M", ean: EAN_A, name: "Tričko", quantity: 2 },
    { id: `${id}-b`, sku: "CAP", ean: EAN_B, name: "Čepice", quantity: 1 },
  ],
  ...patch,
});

class FakeReturns implements ReturnsModel {
  public inspections: { orderId: string; items: InspectedItem[] }[] = [];

  public constructor(public orders: ReturnOrder[]) {}

  public queue(): Promise<ReturnOrder[]> {
    return Promise.resolve(this.orders.filter((order) => order.orderStatus === "VRACENA"));
  }

  public scan(code: string): Promise<ReturnOrder> {
    const order = this.orders.find((item) => item.trackingNumber === code || item.orderNumber === code);
    return order ? Promise.resolve(order) : Promise.reject(new ApiError("not_found", 404));
  }

  public manualIntake(orderId: string): Promise<ReturnOrder> {
    this.orders = this.orders.map((order) =>
      order.orderId === orderId ? { ...order, orderStatus: "VRACENA", needsManualIntake: false } : order,
    );
    const order = this.orders.find((item) => item.orderId === orderId);
    return order ? Promise.resolve(order) : Promise.reject(new ApiError("not_found", 404));
  }

  public inspect(orderId: string, items: InspectedItem[]): Promise<void> {
    const order = this.orders.find((item) => item.orderId === orderId);
    const isFull = order?.items.every((item) =>
      items.some((entry) => entry.itemId === item.id && entry.undamaged + entry.damaged === item.quantity),
    );
    if (isFull !== true) return Promise.reject(new ApiError("validation_failed", 422));
    this.inspections.push({ orderId, items });
    this.orders = this.orders.filter((item) => item.orderId !== orderId);
    return Promise.resolve();
  }
}

async function open(...orders: ReturnOrder[]) {
  const model = new FakeReturns(orders);
  const audio = new RecordingAudio();
  const presenter = new ReturnIntakePresenter(model, audio);
  presenter.start();
  await settle();
  return { model, audio, presenter };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("ReturnIntakePresenter", () => {
  it("AC-32.1: closes a scanned return with everything undamaged", async () => {
    const { model, presenter } = await open(returned("1"), returned("2"));
    await presenter.submitCode("TRACK1");
    expect(presenter.getState().current).toMatchObject({ orderNumber: "2026-1", damagedTotal: 0 });
    await presenter.finish();
    expect(model.inspections).toEqual([
      {
        orderId: "1",
        items: [
          { itemId: "1-a", undamaged: 2, damaged: 0 },
          { itemId: "1-b", undamaged: 1, damaged: 0 },
        ],
      },
    ]);
    expect(presenter.getState()).toMatchObject({ current: null, queue: [{ orderNumber: "2026-2" }] });
  });

  it("AC-32.2, NFR-09: sets one undamaged and one damaged piece with the arrows alone", async () => {
    const { model, presenter } = await open(returned("1"), returned("2"));
    presenter.onShortcut("ArrowDown");
    presenter.onShortcut("Enter");
    expect(presenter.getState().current?.orderNumber).toBe("2026-2");
    for (let i = 0; i < 5; i += 1) presenter.onShortcut("ArrowRight");
    expect(presenter.getState().current?.items[0]).toMatchObject({ undamaged: 0, damaged: 2 });
    presenter.onShortcut("ArrowLeft");
    expect(presenter.getState().current?.items[0]).toMatchObject({ undamaged: 1, damaged: 1 });
    presenter.onShortcut("Enter");
    await settle();
    expect(model.inspections[0]?.items[0]).toEqual({ itemId: "2-a", undamaged: 1, damaged: 1 });
  });

  it("UC-05 alt 2a: offers manual intake while the carrier still has the parcel", async () => {
    const early = returned("9", { orderStatus: "PREDANA_DOPRAVCI", needsManualIntake: true });
    const { model, presenter } = await open(early);
    await presenter.submitCode("TRACK9");
    expect(presenter.getState()).toMatchObject({ current: null, intake: { orderNumber: "2026-9" } });

    presenter.onShortcut("Escape");
    expect(presenter.getState().intake).toBeNull();
    expect(model.orders[0]?.orderStatus).toBe("PREDANA_DOPRAVCI");

    await presenter.submitCode("2026-9");
    presenter.onShortcut("F9");
    await settle();
    expect(model.orders[0]?.orderStatus).toBe("VRACENA");
    expect(presenter.getState()).toMatchObject({ intake: null, current: { orderNumber: "2026-9" } });
  });

  it("selects an item by its EAN and does not lose counts to another parcel", async () => {
    const { presenter } = await open(returned("1"), returned("2"));
    await presenter.submitCode("TRACK1");
    await presenter.submitCode(EAN_B);
    presenter.onShortcut("ArrowRight");
    expect(presenter.getState().current?.items.map((item) => item.damaged)).toEqual([0, 1]);

    await presenter.submitCode("TRACK2");
    expect(presenter.getState()).toMatchObject({
      banner: { message: { key: "returns.finishFirst" } },
      current: { orderNumber: "2026-1", damagedTotal: 1 },
    });
    presenter.onShortcut("Escape");
    await presenter.submitCode("TRACK2");
    expect(presenter.getState().current).toMatchObject({ orderNumber: "2026-2", damagedTotal: 0 });
  });

  it("refuses unknown parcels and parcels that were not returned", async () => {
    const { audio, presenter } = await open(returned("1", { orderStatus: "DORUCENA" }));
    await presenter.submitCode("NOPE");
    expect(presenter.getState().banner?.message.key).toBe("returns.unknownParcel");
    await presenter.submitCode("TRACK1");
    expect(presenter.getState().banner?.message.key).toBe("returns.notReturned");
    expect(audio.played).toEqual(["error", "error"]);
    expect(presenter.getState().current).toBeNull();
  });

  it("AC-31.1: a newly returned order appears in the queue by itself", async () => {
    const { model, presenter } = await open();
    expect(presenter.getState().queue).toEqual([]);
    model.orders = [returned("5")];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(presenter.getState().queue).toMatchObject([{ orderNumber: "2026-5", pieces: 3 }]);
  });

  it("F2 opens the next return in the queue", async () => {
    const { presenter } = await open(returned("1"), returned("2"));
    await presenter.next();
    expect(presenter.getState().current?.orderNumber).toBe("2026-1");
    await presenter.next();
    expect(presenter.getState().current?.orderNumber).toBe("2026-2");
  });
});
