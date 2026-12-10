import type { ApiClient } from "./apiClient";
import type {
  CarrierCode,
  HandoverResult,
  InspectedItem,
  PackingOrder,
  PackRequest,
  Parcel,
  PickingOrder,
  ReturnOrder,
} from "./dto";

const id = encodeURIComponent;

export interface PickingModel {
  next(afterOrderId?: string): Promise<PickingOrder | null>;
  scan(orderId: string, ean: string): Promise<PickingOrder>;
  complete(orderId: string): Promise<void>;
  reportMissing(orderId: string, itemId: string): Promise<void>;
}

export class PickingRepository implements PickingModel {
  public constructor(private readonly api: ApiClient) {}

  public next(afterOrderId?: string): Promise<PickingOrder | null> {
    return this.api.getOptional("/api/warehouse/picking/next", { after: afterOrderId });
  }

  public scan(orderId: string, ean: string): Promise<PickingOrder> {
    return this.api.post(`/api/warehouse/picking/${id(orderId)}/scan`, { ean });
  }

  public complete(orderId: string): Promise<void> {
    return this.api.postVoid(`/api/warehouse/picking/${id(orderId)}/complete`);
  }

  public reportMissing(orderId: string, itemId: string): Promise<void> {
    return this.api.postVoid(`/api/warehouse/picking/${id(orderId)}/missing`, { itemId });
  }
}

export interface PackingModel {
  load(orderNumber: string): Promise<PackingOrder>;
  pack(orderId: string, request: PackRequest): Promise<PackingOrder>;
  reprint(orderId: string): Promise<PackingOrder>;
}

export class PackingRepository implements PackingModel {
  public constructor(private readonly api: ApiClient) {}

  public load(orderNumber: string): Promise<PackingOrder> {
    return this.api.get(`/api/warehouse/packing/${id(orderNumber)}`);
  }

  public pack(orderId: string, request: PackRequest): Promise<PackingOrder> {
    return this.api.post(`/api/warehouse/packing/${id(orderId)}`, request);
  }

  public reprint(orderId: string): Promise<PackingOrder> {
    return this.api.post(`/api/warehouse/packing/${id(orderId)}/reprint`);
  }
}

export interface HandoverModel {
  parcels(carrier: CarrierCode): Promise<Parcel[]>;
  scan(carrier: CarrierCode, trackingNumber: string): Promise<Parcel>;
  confirm(carrier: CarrierCode, trackingNumbers: string[]): Promise<HandoverResult>;
  protocolUrl(protocolId: string): string;
}

export class HandoverRepository implements HandoverModel {
  public constructor(private readonly api: ApiClient) {}

  public parcels(carrier: CarrierCode): Promise<Parcel[]> {
    return this.api.get(`/api/warehouse/handover/${id(carrier)}`);
  }

  public scan(carrier: CarrierCode, trackingNumber: string): Promise<Parcel> {
    return this.api.post(`/api/warehouse/handover/${id(carrier)}/scan`, { trackingNumber });
  }

  public confirm(carrier: CarrierCode, trackingNumbers: string[]): Promise<HandoverResult> {
    return this.api.post(`/api/warehouse/handover/${id(carrier)}/confirm`, { trackingNumbers });
  }

  public protocolUrl(protocolId: string): string {
    return `/api/warehouse/handover/protocols/${id(protocolId)}.pdf`;
  }
}

export interface ReturnsModel {
  queue(): Promise<ReturnOrder[]>;
  scan(code: string): Promise<ReturnOrder>;
  manualIntake(orderId: string): Promise<ReturnOrder>;
  inspect(orderId: string, items: InspectedItem[]): Promise<void>;
}

export class ReturnsRepository implements ReturnsModel {
  public constructor(private readonly api: ApiClient) {}

  public queue(): Promise<ReturnOrder[]> {
    return this.api.get("/api/warehouse/returns");
  }

  public scan(code: string): Promise<ReturnOrder> {
    return this.api.post("/api/warehouse/returns/scan", { code });
  }

  public manualIntake(orderId: string): Promise<ReturnOrder> {
    return this.api.post(`/api/warehouse/returns/${id(orderId)}/manual-intake`);
  }

  public inspect(orderId: string, items: InspectedItem[]): Promise<void> {
    return this.api.postVoid(`/api/warehouse/returns/${id(orderId)}/inspect`, { items });
  }
}
