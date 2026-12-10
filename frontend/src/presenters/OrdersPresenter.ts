import type { Message } from "../i18n";
import { ORDER_STATUSES, type OrderQuery } from "../models/dto";
import type { OrderModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";
import { formatDateTime, formatMoney } from "./formatting";
import { EMPTY_PAGER, type PagerState, toPager } from "./paging";

export interface OrderFilters {
  status: string;
  paymentMethod: string;
  dateFrom: string;
  dateTo: string;
  search: string;
}

export interface OrderListRow {
  id: string;
  orderNumber: string;
  customerName: string;
  status: string;
  cancelReason: string | null;
  paymentMethod: string;
  routingPath: string | null;
  carrierCode: string;
  total: string;
  createdAt: string;
}

export interface OrdersState {
  loading: boolean;
  statuses: readonly string[];
  filters: OrderFilters;
  hasFilters: boolean;
  /** The applied filters for the address bar, so Back returns to the same list. */
  urlQuery: string;
  dateError: Message | null;
  rows: OrderListRow[];
  pager: PagerState;
  error: Message | null;
}

const NO_FILTERS: OrderFilters = { status: "", paymentMethod: "", dateFrom: "", dateTo: "", search: "" };
const FILTER_KEYS = Object.keys(NO_FILTERS) as (keyof OrderFilters)[];

export class OrdersPresenter extends BasePresenter<OrdersState> {
  private readonly gate = new RequestGate();
  private page: number;

  public constructor(
    private readonly model: OrderModel,
    urlQuery = "",
  ) {
    const params = new URLSearchParams(urlQuery);
    const filters = { ...NO_FILTERS };
    for (const key of FILTER_KEYS) filters[key] = params.get(key) ?? "";
    const page = Math.max(1, Math.trunc(Number(params.get("page") ?? 1)) || 1);
    super({
      loading: true,
      statuses: ORDER_STATUSES,
      filters,
      hasFilters: isFiltered(filters),
      urlQuery: toUrlQuery(filters, page),
      dateError: null,
      rows: [],
      pager: EMPTY_PAGER,
      error: null,
    });
    this.page = page;
  }

  public async load(): Promise<void> {
    const { filters } = this.getState();
    if (filters.dateFrom !== "" && filters.dateTo !== "" && filters.dateFrom > filters.dateTo) {
      this.gate.close();
      this.setState({ dateError: { key: "common.dateRangeInvalid" }, loading: false });
      return;
    }
    const isCurrent = this.gate.open();
    this.setState({
      loading: true,
      dateError: null,
      error: null,
      hasFilters: isFiltered(filters),
      urlQuery: toUrlQuery(filters, this.page),
    });
    try {
      const result = await this.model.list(toQuery(filters, this.page));
      if (!isCurrent()) return;
      this.setState({
        loading: false,
        pager: toPager(result),
        rows: result.items.map((row) => ({
          id: row.id,
          orderNumber: row.orderNumber,
          customerName: row.customerName,
          status: row.status,
          cancelReason: row.cancelReason,
          paymentMethod: row.paymentMethod,
          routingPath: row.routingPath,
          carrierCode: row.carrierCode,
          total: formatMoney(row.totalAmount),
          createdAt: formatDateTime(row.createdAt),
        })),
      });
    } catch (error) {
      if (isCurrent()) this.setState({ loading: false, error: toErrorMessage(error) });
    }
  }

  public stop(): void {
    this.gate.close();
  }

  /** Lists and dates apply at once. */
  public async setFilter(patch: Partial<OrderFilters>): Promise<void> {
    this.setState({ filters: { ...this.getState().filters, ...patch } });
    this.page = 1;
    await this.load();
  }

  /** Typing only changes the field, `applySearch` runs the search. */
  public setSearch(search: string): void {
    this.setState({ filters: { ...this.getState().filters, search } });
  }

  public async applySearch(): Promise<void> {
    await this.setFilter({ search: this.getState().filters.search.trim() });
  }

  public async clearFilters(): Promise<void> {
    await this.setFilter(NO_FILTERS);
  }

  public async goToPage(page: number): Promise<void> {
    this.page = Math.max(1, page);
    await this.load();
  }
}

function isFiltered(filters: OrderFilters): boolean {
  return FILTER_KEYS.some((key) => filters[key] !== "");
}

function toQuery(filters: OrderFilters, page: number): OrderQuery {
  const query: OrderQuery = { page };
  for (const key of FILTER_KEYS) {
    const value = filters[key].trim();
    if (value !== "") query[key] = value;
  }
  return query;
}

function toUrlQuery(filters: OrderFilters, page: number): string {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) if (filters[key] !== "") params.set(key, filters[key]);
  if (page > 1) params.set("page", String(page));
  return params.toString();
}
