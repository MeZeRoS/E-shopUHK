import { describe, expect, it, vi } from "vitest";
import { translate } from "../../src/i18n";
import { ApiError } from "../../src/models/apiClient";
import type { CarrierCode, HandoverResult, Parcel } from "../../src/models/dto";
import type { HandoverModel } from "../../src/models/warehouseRepositories";
import { HandoverPresenter } from "../../src/presenters/warehouse/HandoverPresenter";
import { defer, RecordingAudio, settle } from "../support/fixtures";

const parcel = (trackingNumber: string, carrierCode: CarrierCode): Parcel => ({
  orderId: `o-${trackingNumber}`,
  orderNumber: `2026-${trackingNumber}`,
  trackingNumber,
  carrierCode,
  weightG: 1250,
  codAmount: carrierCode === "PPL" ? "890.00" : null,
});

class FakeHandover implements HandoverModel {
  public ready = [parcel("PPL1", "PPL"), parcel("PPL2", "PPL"), parcel("DPD1", "DPD")];
  public confirmed: string[][] = [];

  public parcels(carrier: CarrierCode): Promise<Parcel[]> {
    return Promise.resolve(this.ready.filter((item) => item.carrierCode === carrier));
  }

  public scan(carrier: CarrierCode, trackingNumber: string): Promise<Parcel> {
    const found = this.ready.find((item) => item.trackingNumber === trackingNumber);
    if (!found) return Promise.reject(new ApiError("not_found", 404));
    if (found.carrierCode !== carrier) return Promise.reject(new ApiError("wrong_carrier", 409));
    return Promise.resolve(found);
  }

  public confirm(_: CarrierCode, trackingNumbers: string[]): Promise<HandoverResult> {
    this.confirmed.push(trackingNumbers);
    this.ready = this.ready.filter((item) => !trackingNumbers.includes(item.trackingNumber));
    return Promise.resolve({ protocolId: "p-1", count: trackingNumbers.length });
  }

  public protocolUrl(protocolId: string): string {
    return `/protocols/${protocolId}.pdf`;
  }
}

async function open(carrier: CarrierCode | null = "PPL") {
  const model = new FakeHandover();
  const audio = new RecordingAudio();
  const presenter = new HandoverPresenter(model, audio);
  presenter.start();
  if (carrier) await presenter.selectCarrier(carrier);
  const scanned = () =>
    presenter
      .getState()
      .parcels.filter((row) => row.isScanned)
      .map((row) => row.trackingNumber);
  return { model, audio, presenter, scanned };
}

describe("HandoverPresenter", () => {
  it("AC-28.2: refuses a DPD parcel during the PPL handover", async () => {
    const { audio, presenter, scanned } = await open("PPL");
    await presenter.submitCode("DPD1");
    expect(audio.played).toEqual(["error"]);
    expect(presenter.getState().banner).toEqual({ kind: "error", message: { key: "error.wrong_carrier" } });
    expect(translate("cs", "error.wrong_carrier")).toContain("Nesprávný dopravce");
    expect(scanned()).toEqual([]);
  });

  it("AC-28.1: hands over all scanned parcels and links to the PDF protocol", async () => {
    const { model, presenter } = await open("PPL");
    presenter.onScan("PPL1");
    await presenter.submitCode("PPL2");
    expect(presenter.getState().scannedCount).toBe(2);
    presenter.onShortcut("Enter");
    await settle();
    expect(model.confirmed).toEqual([["PPL1", "PPL2"]]);
    expect(presenter.getState()).toMatchObject({
      result: { count: 2, protocolUrl: "/protocols/p-1.pdf" },
      parcels: [],
      scannedCount: 0,
    });
  });

  it("warns about parcels left behind, including one that became ready meanwhile", async () => {
    const { model, presenter } = await open("PPL");
    await presenter.submitCode("PPL1");
    await presenter.submitCode("PPL2");
    model.ready.push(parcel("PPL3", "PPL"));
    await presenter.confirm();
    expect(model.confirmed).toEqual([]);
    expect(presenter.getState().unscanned?.map((row) => row.trackingNumber)).toEqual(["PPL3"]);

    presenter.onShortcut("Escape");
    expect(presenter.getState().unscanned).toBeNull();
    await presenter.confirm();
    presenter.onShortcut("F9");
    await settle();
    expect(model.confirmed).toEqual([["PPL1", "PPL2"]]);
    expect(presenter.getState()).toMatchObject({ unscanned: null, parcels: [{ trackingNumber: "PPL3" }] });
  });

  it("needs a carrier and at least one scanned parcel", async () => {
    const { model, presenter } = await open(null);
    await presenter.submitCode("PPL1");
    expect(presenter.getState().banner?.message.key).toBe("handover.carrierFirst");
    await presenter.selectCarrier("PPL");
    await presenter.confirm();
    expect(presenter.getState().banner?.message.key).toBe("handover.nothingScanned");
    expect(model.confirmed).toEqual([]);
  });

  it("refuses a second scan of the same parcel and an unknown number", async () => {
    const { audio, presenter, scanned } = await open("PPL");
    await presenter.submitCode("PPL1");
    await presenter.submitCode("PPL1");
    expect(presenter.getState().banner?.message.key).toBe("handover.alreadyScanned");
    await presenter.submitCode("XXX");
    expect(presenter.getState().banner?.message.key).toBe("handover.unknownParcel");
    expect(audio.played).toEqual(["success", "error", "error"]);
    expect(scanned()).toEqual(["PPL1"]);
  });

  it("NFR-09: arrows change the carrier and the scans of each carrier are kept", async () => {
    const { presenter, scanned } = await open("PPL");
    await presenter.submitCode("PPL1");
    presenter.onShortcut("ArrowDown");
    await settle();
    expect(presenter.getState()).toMatchObject({ carrier: "ZASILKOVNA", scannedCount: 0, canConfirm: false });
    presenter.onShortcut("ArrowUp");
    await settle();
    expect(presenter.getState().carrier).toBe("PPL");
    expect(scanned()).toEqual(["PPL1"]);
  });

  it("does not show one carrier's parcels under another", async () => {
    const { model, presenter } = await open(null);
    const slow = defer<Parcel[]>();
    vi.spyOn(model, "parcels").mockReturnValueOnce(slow.promise);
    const first = presenter.selectCarrier("PPL");
    await presenter.selectCarrier("DPD");
    slow.resolve([parcel("PPL1", "PPL")]);
    await first;
    expect(presenter.getState().parcels.map((row) => row.trackingNumber)).toEqual(["DPD1"]);
  });

  it("forgets a scanned parcel that somebody else handed over", async () => {
    const { model, presenter } = await open("PPL");
    await presenter.submitCode("PPL1");
    model.ready = model.ready.filter((item) => item.trackingNumber !== "PPL1");
    await presenter.confirm();
    expect(model.confirmed).toEqual([]);
    expect(presenter.getState()).toMatchObject({
      scannedCount: 0,
      banner: { message: { key: "handover.nothingScanned" } },
    });
  });

  it("NFR-11: formats weight and COD amount", async () => {
    const { presenter } = await open("PPL");
    expect(presenter.getState().parcels[0]).toMatchObject({ weight: "1 250 g", cod: "890,00 Kč" });
  });
});
