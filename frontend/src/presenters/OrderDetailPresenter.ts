import type { Message } from "../i18n";
import type { User } from "../models/dto";
import type { OrderModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";
import { type OrderViewModel, presentOrder } from "./orderViewModel";

export interface OrderDetailState {
  loading: boolean;
  order: OrderViewModel | null;
  invoice: { number: string; url: string } | null;
  auditPath: string | null;
  error: Message | null;
}

export class OrderDetailPresenter extends BasePresenter<OrderDetailState> {
  private readonly gate = new RequestGate();

  public constructor(
    private readonly model: OrderModel,
    private readonly id: string,
    private readonly user: User,
  ) {
    super({ loading: true, order: null, invoice: null, auditPath: null, error: null });
  }

  public async load(): Promise<void> {
    const isCurrent = this.gate.open();
    this.setState({ loading: true, error: null });
    try {
      const order = await this.model.detail(this.id);
      if (!isCurrent()) return;
      const { invoiceNumber } = order;
      this.setState({
        loading: false,
        order: presentOrder(order),
        invoice: invoiceNumber === null ? null : { number: invoiceNumber, url: this.model.invoiceUrl(order.id) },
        auditPath: this.user.role === "ADMIN" ? `/admin/audit?search=${encodeURIComponent(order.orderNumber)}` : null,
      });
    } catch (error) {
      if (isCurrent()) this.setState({ loading: false, error: toErrorMessage(error) });
    }
  }

  public stop(): void {
    this.gate.close();
  }
}
