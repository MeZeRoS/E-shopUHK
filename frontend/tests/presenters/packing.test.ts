import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translate } from "../../src/i18n";
import { ApiError } from "../../src/models/apiClient";
import type { PackingOrder, PackRequest } from "../../src/models/dto";
import type { PackingModel } from "../../src/models/warehouseRepositories";
import { deviates, deviationPercent, LABEL_POLL_MS, PackingPresenter } from "../../src/presenters/warehouse/PackingPresenter";
import { RecordingAudio, settle } from "../support/fixtures";

class FakePacking implements PackingModel {
  public packed: PackRequest[] = [];
  public loads = 0;
  /** What the label becomes right after packing. */
  public labelAfterPacking: PackingOrder["labelState"] = "PRINTED";
  /** The weight the server compares with. It can differ from what the client was told. */
  public serverExpectedG: number;

  public constructor(public order: PackingOrder) {
    this.serverExpectedG = order.expectedWeightG;
  }

  public load(orderNumber: string): Promise<PackingOrder> {
    this.loads += 1;
    if (orderNumber !== this.order.orderNumber) return Promise.reject(new ApiError("not_found", 404));
    return Promise.resolve(this.order);
  }

  public pack(_: string, request: PackRequest): Promise<PackingOrder> {
    const isOff = Math.abs(request.weightG - this.serverExpectedG) > this.serverExpectedG * 0.2;
    if (isOff && !request.confirmDeviation) return Promise.reject(new ApiError("weight_deviation", 409));
    this.packed.push(request);
    const { packagingType, weightG } = request;
    this.order = { ...this.order, packagingType, weightG, labelState: this.labelAfterPacking };
    return Promise.resolve(this.order);
  }

  public reprint(): Promise<PackingOrder> {
    this.order = { ...this.order, labelState: "PRINTING" };
    return Promise.resolve(this.order);
  }
}

const ORDER: PackingOrder = {
  orderId: "o-1",
  orderNumber: "2026-000001",
  orderStatus: "VYCHYSTANO",
  carrierCode: "PPL",
  expectedWeightG: 1000,
  packagingType: null,
  weightG: null,
  trackingNumber: null,
  labelState: "NOT_PACKED",
  items: [{ sku: "TEE-M", name: "Tričko", quantity: 2 }],
};

async function open(patch: Partial<PackingOrder> = {}) {
  const model = new FakePacking({ ...ORDER, ...patch });
  const audio = new RecordingAudio();
  const presenter = new PackingPresenter(model, audio);
  presenter.start();
  await presenter.submitCode(ORDER.orderNumber);
  return { model, audio, presenter };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("PackingPresenter", () => {
  it("AC-25.1: warns about 1 300 g instead of 1 000 g with 30 % and saves only after confirmation", async () => {
    const { model, presenter } = await open();
    presenter.selectPackaging("BOX_M");
    presenter.setWeight("1 300");
    await presenter.pack();
    const { deviation } = presenter.getState();
    expect(deviation?.params?.percent).toBe("30 %");
    expect(deviation && translate("cs", deviation.key, deviation.params)).toContain("o 30 % více");
    expect(model.packed).toEqual([]);

    // Neither Enter nor another scan confirms by accident.
    presenter.onShortcut("Enter");
    await presenter.submitCode("2026-000009");
    expect(model.packed).toEqual([]);

    presenter.onShortcut("F9");
    await settle();
    expect(model.packed).toEqual([{ packagingType: "BOX_M", weightG: 1300, confirmDeviation: true }]);
    expect(presenter.getState().deviation).toBeNull();
  });

  it("AC-25.1: going back to the weight saves nothing and puts the cursor there", async () => {
    const { model, presenter } = await open();
    presenter.selectPackaging("BOX_S");
    presenter.setWeight("700");
    await presenter.pack();
    expect(presenter.getState().deviation?.key).toBe("packing.deviationBelow");
    const before = presenter.getState().weightFocusRequest;
    presenter.onShortcut("Escape");
    expect(presenter.getState()).toMatchObject({ deviation: null, weight: "700", weightFocusRequest: before + 1 });

    presenter.setWeight("1000");
    await presenter.pack();
    expect(model.packed).toEqual([{ packagingType: "BOX_S", weightG: 1000, confirmDeviation: false }]);
  });

  it("AC-25.1: exactly 20 % passes and a little more never reads as 20 %", () => {
    expect([1200, 800, 1201, 799].map((weight) => deviates(weight, 1000))).toEqual([false, false, true, true]);
    expect(deviationPercent(1300, 1000)).toBe(30);
    expect(deviationPercent(12001, 10000)).toBe(20.1);
  });

  it("AC-25.1: asks as well when only the server sees the deviation", async () => {
    const { model, presenter } = await open();
    model.serverExpectedG = 2000;
    presenter.selectPackaging("BOX_S");
    presenter.setWeight("1000");
    await presenter.pack();
    expect(model.packed).toEqual([]);
    expect(presenter.getState().deviation).not.toBeNull();
    await presenter.confirmDeviation();
    expect(model.packed).toEqual([{ packagingType: "BOX_S", weightG: 1000, confirmDeviation: true }]);
  });

  it("marks a missing packaging and an invalid weight", async () => {
    const { model, audio, presenter } = await open();
    for (const weight of ["", "0", "1,5", "12kg", "100001"]) {
      presenter.setWeight(weight);
      await presenter.pack();
      expect(presenter.getState()).toMatchObject({
        packagingError: { key: "packing.packagingRequired" },
        weightError: { key: "packing.weightInvalid" },
      });
    }
    expect(audio.played.at(-1)).toBe("error");
    expect(model.packed).toEqual([]);
  });

  it("NFR-09: arrows choose the packaging and F2 starts the next order", async () => {
    const { presenter } = await open();
    const chosen = (["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"] as const).map((key) => {
      presenter.onShortcut(key);
      return presenter.getState().packaging;
    });
    expect(chosen).toEqual(["ENVELOPE", "BOX_S", "ENVELOPE", "ENVELOPE"]);
    presenter.onShortcut("F2");
    expect(presenter.getState()).toMatchObject({ order: null, packaging: null, canPack: false });
  });

  it("AC-26.1: asks for the label every 2 s until it is printed, then stops", async () => {
    const { model, audio, presenter } = await open();
    model.labelAfterPacking = "WAITING_FOR_LABEL";
    presenter.selectPackaging("BOX_M");
    presenter.setWeight("1000");
    await presenter.pack();
    const loads = model.loads;
    await vi.advanceTimersByTimeAsync(LABEL_POLL_MS * 2);
    expect(model.loads).toBe(loads + 2);
    expect(presenter.getState().order?.labelState).toBe("WAITING_FOR_LABEL");

    model.order = { ...model.order, labelState: "PRINTING" };
    await vi.advanceTimersByTimeAsync(LABEL_POLL_MS);
    expect(presenter.getState().order?.labelState).toBe("PRINTING");
    model.order = { ...model.order, labelState: "PRINTED", trackingNumber: "PPL1" };
    audio.played.length = 0;
    await vi.advanceTimersByTimeAsync(LABEL_POLL_MS * 5);
    expect(model.loads).toBe(loads + 4);
    expect(audio.played).toEqual(["success"]);
    expect(presenter.getState()).toMatchObject({ canReprint: true, order: { trackingNumber: "PPL1" } });
  });

  it("keeps polling after a lost connection and after a new start, but not for an order put aside", async () => {
    const { model, presenter } = await open({ labelState: "WAITING_FOR_LABEL", orderStatus: "VYCHYSTANO" });
    vi.spyOn(model, "load").mockRejectedValueOnce(new ApiError("network", 0));
    await vi.advanceTimersByTimeAsync(LABEL_POLL_MS);
    expect(presenter.getState().order?.labelState).toBe("WAITING_FOR_LABEL");

    presenter.dispose();
    presenter.stop();
    presenter.start();
    const loads = model.loads;
    await vi.advanceTimersByTimeAsync(LABEL_POLL_MS);
    expect(model.loads).toBe(loads + 1);

    presenter.next();
    await vi.advanceTimersByTimeAsync(LABEL_POLL_MS * 3);
    expect(model.loads).toBe(loads + 1);
  });

  it("F4 reprints a failed label and follows it, but does nothing before packing", async () => {
    const unpacked = await open();
    unpacked.presenter.onShortcut("F4");
    await settle();
    expect(unpacked.model.order.labelState).toBe("NOT_PACKED");

    const { model, audio, presenter } = await open({ labelState: "PRINT_FAILED" });
    presenter.onShortcut("F4");
    await settle();
    expect(presenter.getState().order?.labelState).toBe("PRINTING");
    model.order = { ...model.order, labelState: "PRINT_FAILED" };
    await vi.advanceTimersByTimeAsync(LABEL_POLL_MS);
    expect(audio.played.at(-1)).toBe("error");
    expect(presenter.getState().banner?.message.key).toBe("packing.labelFailed");
  });

  it("does not offer packing for an order that is not picked, and explains an unknown number", async () => {
    const { presenter } = await open({ orderStatus: "V_PRIPRAVE" });
    expect(presenter.getState()).toMatchObject({ canPack: false, banner: { message: { key: "packing.notPicked" } } });
    await presenter.submitCode("2026-999999");
    expect(presenter.getState().banner?.message.key).toBe("packing.notFound");
  });

  it("opens the order from the picking screen's link", async () => {
    const presenter = new PackingPresenter(new FakePacking(ORDER), new RecordingAudio(), ORDER.orderNumber);
    presenter.start();
    await settle();
    expect(presenter.getState()).toMatchObject({ canPack: true, order: { orderNumber: ORDER.orderNumber } });
  });
});
