import { Link } from "react-router";
import type { OrderFilters, OrdersState } from "../../presenters/OrdersPresenter";
import { useI18n } from "../common/i18nContext";
import { Button, Empty, Field, Loading, LoadError, PageHeader, Pager, Status, TableScroll } from "../common/ui";

export interface OrdersViewProps {
  state: OrdersState;
  onFilter: (patch: Partial<OrderFilters>) => void;
  onSearchChange: (search: string) => void;
  onSearch: () => void;
  onClear: () => void;
  onPage: (page: number) => void;
  onRetry: () => void;
}

export function OrdersView({ state, onFilter, onSearchChange, onSearch, onClear, onPage, onRetry }: OrdersViewProps) {
  const { t, code } = useI18n();
  const { filters } = state;
  return (
    <>
      <PageHeader title={t("orders.title")} />
      <form
        role="search"
        className="panel mb-3 grid grid-cols-2 items-start gap-3 p-3 sm:grid-cols-3 lg:grid-cols-[1.4fr_1fr_1fr_1fr_1.6fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <Field label={t("orders.status")}>
          {(field) => (
            <select
              {...field}
              className="control"
              value={filters.status}
              onChange={(event) => onFilter({ status: event.target.value })}
            >
              <option value="">{t("common.all")}</option>
              {state.statuses.map((status) => (
                <option key={status} value={status}>
                  {code("orderStatus", status)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t("orders.payment")}>
          {(field) => (
            <select
              {...field}
              className="control"
              value={filters.paymentMethod}
              onChange={(event) => onFilter({ paymentMethod: event.target.value })}
            >
              <option value="">{t("common.all")}</option>
              <option value="ONLINE">{code("paymentMethod", "ONLINE")}</option>
              <option value="DOBIRKA">{code("paymentMethod", "DOBIRKA")}</option>
            </select>
          )}
        </Field>
        <Field label={t("common.dateFrom")} error={state.dateError}>
          {(field) => (
            <input
              {...field}
              className="control"
              type="date"
              value={filters.dateFrom}
              onChange={(event) => onFilter({ dateFrom: event.target.value })}
            />
          )}
        </Field>
        <Field label={t("common.dateTo")}>
          {(field) => (
            <input
              {...field}
              className="control"
              type="date"
              value={filters.dateTo}
              onChange={(event) => onFilter({ dateTo: event.target.value })}
            />
          )}
        </Field>
        <Field label={t("orders.search")}>
          {(field) => (
            <input
              {...field}
              className="control"
              type="search"
              placeholder="2026-000123"
              value={filters.search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          )}
        </Field>
        <div className="flex flex-wrap gap-2 self-start pt-[23px]">
          <Button type="submit" variant="primary">
            {t("common.search")}
          </Button>
          {state.hasFilters && (
            <Button variant="quiet" onClick={onClear}>
              {t("orders.clear")}
            </Button>
          )}
        </div>
      </form>
      {state.error && <LoadError error={state.error} onRetry={onRetry} />}
      {state.error === null && (
        <div className="panel" aria-busy={state.loading}>
          {state.loading && state.rows.length === 0 && <Loading />}
          {!state.loading && state.rows.length === 0 && (
            <Empty title={t(state.hasFilters ? "orders.empty" : "orders.emptyAll")} />
          )}
          {state.rows.length > 0 && (
            <TableScroll label={t("orders.title")}>
              <table className={`data-table ${state.loading ? "opacity-60" : ""}`}>
                <thead>
                  <tr>
                    <th scope="col">{t("orders.number")}</th>
                    <th scope="col">{t("orders.status")}</th>
                    <th scope="col">{t("orders.customer")}</th>
                    <th scope="col">{t("orders.payment")}</th>
                    <th scope="col" className="max-md:hidden">
                      {t("orders.route")}
                    </th>
                    <th scope="col" className="max-md:hidden">
                      {t("orders.carrier")}
                    </th>
                    <th scope="col" className="num">
                      {t("orders.amount")}
                    </th>
                    <th scope="col">{t("orders.created")}</th>
                  </tr>
                </thead>
                <tbody>
                  {state.rows.map((row) => (
                    <tr key={row.id} data-testid="order-row" data-status={row.status} className="hover:bg-sunken">
                      <td>
                        <Link to={`/orders/${row.id}`} className="text-link code whitespace-nowrap">
                          {row.orderNumber}
                        </Link>
                      </td>
                      <td>
                        <Status group="orderStatus" value={row.status} />
                        {row.cancelReason !== null && (
                          <span className="block pl-4 text-[13px] text-muted">
                            {code("cancelReason", row.cancelReason)}
                          </span>
                        )}
                      </td>
                      <td>{row.customerName}</td>
                      <td>{code("paymentMethod", row.paymentMethod)}</td>
                      <td className="max-md:hidden">
                        {row.routingPath === null ? "–" : code("routingPath", row.routingPath)}
                      </td>
                      <td className="max-md:hidden">{code("carrier", row.carrierCode)}</td>
                      <td className="num">{row.total}</td>
                      <td className="whitespace-nowrap">{row.createdAt}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
          {state.rows.length > 0 && <Pager pager={state.pager} onPage={onPage} />}
        </div>
      )}
    </>
  );
}
