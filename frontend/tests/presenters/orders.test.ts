import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/models/apiClient";
import type { OrderDetail, OrderQuery, OrderRow, Page } from "../../src/models/dto";
import type { OrderModel } from "../../src/models/officeRepositories";
import { OrderDetailPresenter } from "../../src/presenters/OrderDetailPresenter";
import { OrdersPresenter } from "../../src/presenters/OrdersPresenter";
import { ADMIN, defer, MANAGER, orderDetail, orderRow, pageOf } from "../support/fixtures";

/** Filters like the server, so a filter that is not sent does not work. */
class FakeOrders implements OrderModel {
  public queries: OrderQuery[] = [];
  public detailDto = orderDetail();

  private readonly rows = [
    orderRow({ id: "1", orderNumber: "2026-000001", status: "VYJIMKA", paymentMethod: "DOBIRKA" }),
    orderRow({ id: "2", orderNumber: "2026-000002", status: "DORUCENA", paymentMethod: "ONLINE" }),
    orderRow({ id: "3", orderNumber: "2026-000003", status: "VYJIMKA", paymentMethod: "ONLINE" }),
  ];

  public list(query: OrderQuery): Promise<Page<OrderRow>> {
    this.queries.push(query);
    const items = this.rows.filter(
      (row) =>
        (query.status === undefined || row.status === query.status) &&
        (query.paymentMethod === undefined || row.paymentMethod === query.paymentMethod) &&
        (query.search === undefined || row.orderNumber.includes(query.search)),
    );
    return Promise.resolve(pageOf(items, { page: query.page }));
  }

  public detail(): Promise<OrderDetail> {
    return Promise.resolve(this.detailDto);
  }

  public invoiceUrl(orderId: string): string {
    return `/invoice/${orderId}`;
  }
}

const ids = (presenter: OrdersPresenter) => presenter.getState().rows.map((row) => row.id);

describe("OrdersPresenter", () => {
  it("AC-35.1: shows only exceptions when filtered by VYJIMKA, and everything after clearing", async () => {
    const presenter = new OrdersPresenter(new FakeOrders());
    await presenter.load();
    expect(ids(presenter)).toEqual(["1", "2", "3"]);
    await presenter.setFilter({ status: "VYJIMKA" });
    expect(ids(presenter)).toEqual(["1", "3"]);
    await presenter.setFilter({ paymentMethod: "ONLINE" });
    expect(ids(presenter)).toEqual(["3"]);
    await presenter.clearFilters();
    expect(ids(presenter)).toEqual(["1", "2", "3"]);
    expect(presenter.getState().hasFilters).toBe(false);
  });

  it("AC-35.1: searches by order number only when asked to", async () => {
    const model = new FakeOrders();
    const presenter = new OrdersPresenter(model);
    await presenter.load();
    presenter.setSearch(" 000002 ");
    expect(model.queries).toHaveLength(1);
    await presenter.applySearch();
    expect(ids(presenter)).toEqual(["2"]);
  });

  it("starts from the filters in the address bar and keeps it up to date", async () => {
    const model = new FakeOrders();
    const presenter = new OrdersPresenter(model, "status=VYJIMKA&page=2");
    await presenter.load();
    expect(model.queries).toEqual([{ status: "VYJIMKA", page: 2 }]);
    await presenter.setFilter({ dateFrom: "2026-12-01" });
    expect(model.queries.at(-1)).toEqual({ status: "VYJIMKA", dateFrom: "2026-12-01", page: 1 });
    expect(presenter.getState().urlQuery).toBe("status=VYJIMKA&dateFrom=2026-12-01");
  });

  it("does not send a period that ends before it starts", async () => {
    const model = new FakeOrders();
    const presenter = new OrdersPresenter(model);
    await presenter.setFilter({ dateFrom: "2026-12-10" });
    await presenter.setFilter({ dateTo: "2026-12-09" });
    expect(presenter.getState().dateError).toEqual({ key: "common.dateRangeInvalid" });
    expect(model.queries).toHaveLength(1);
  });

  it("ignores the answer to an older filter", async () => {
    const model = new FakeOrders();
    const slow = defer<Page<OrderRow>>();
    const presenter = new OrdersPresenter(model);
    vi.spyOn(model, "list").mockReturnValueOnce(slow.promise);
    const older = presenter.load();
    await presenter.setFilter({ status: "DORUCENA" });
    slow.resolve(pageOf([orderRow({ id: "stale" })]));
    await older;
    expect(ids(presenter)).toEqual(["2"]);
  });
});

describe("OrderDetailPresenter", () => {
  it("NFR-11: formats amounts, times and the exact line total", async () => {
    const model = new FakeOrders();
    const presenter = new OrderDetailPresenter(model, "o-1", MANAGER);
    await presenter.load();
    expect(presenter.getState().order).toMatchObject({
      total: "1 234,50 Kč",
      createdAt: "10. 12. 2026 09:00",
      items: [{ lineTotal: "1 234,50 Kč", picked: "1/3" }],
    });
  });

  it("offers the invoice only once it exists, and the audit log only to the administrator", async () => {
    const model = new FakeOrders();
    const manager = new OrderDetailPresenter(model, "o-1", MANAGER);
    await manager.load();
    expect(manager.getState()).toMatchObject({ invoice: null, auditPath: null });

    model.detailDto = orderDetail({ invoiceNumber: "FV202600001" });
    const admin = new OrderDetailPresenter(model, "o-1", ADMIN);
    await admin.load();
    expect(admin.getState()).toMatchObject({
      invoice: { number: "FV202600001", url: "/invoice/o-1" },
      auditPath: "/admin/audit?search=2026-000001",
    });
  });

  it("explains a missing order", async () => {
    const model = new FakeOrders();
    vi.spyOn(model, "detail").mockRejectedValue(new ApiError("not_found", 404));
    const presenter = new OrderDetailPresenter(model, "nope", MANAGER);
    await presenter.load();
    expect(presenter.getState()).toMatchObject({ loading: false, order: null, error: { key: "error.not_found" } });
  });
});
