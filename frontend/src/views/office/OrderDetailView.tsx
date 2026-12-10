import { Link } from "react-router";
import type { OrderDetailState } from "../../presenters/OrderDetailPresenter";
import type { OrderViewModel } from "../../presenters/orderViewModel";
import { useI18n } from "../common/i18nContext";
import { Facts, Loading, LoadError, PageHeader, Panel, Status, TableScroll } from "../common/ui";
import { AddressesPanel, CustomerFacts, ItemsPanel, PaymentsPanel, RiskPanel } from "./orderPanels";

export interface OrderDetailViewProps {
  state: OrderDetailState;
  onRetry: () => void;
}

const LINK_BUTTON =
  "inline-flex min-h-9 items-center rounded-[3px] border border-control bg-surface px-3.5 py-1.5 text-sm font-semibold hover:bg-sunken";

export function OrderDetailView({ state, onRetry }: OrderDetailViewProps) {
  const { t } = useI18n();
  const { order } = state;
  return (
    <>
      <p className="mb-2 text-sm">
        <Link to="/orders" className="text-link">
          {t("order.back")}
        </Link>
      </p>
      {order === null ? (
        state.error ? (
          <LoadError error={state.error} onRetry={onRetry} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          <PageHeader
            title={t("order.title", { order: order.orderNumber })}
            meta={
              <>
                <span data-testid="order-status">
                  <Status group="orderStatus" value={order.status} />
                </span>
                {order.isLimitedDrop && <strong>{t("order.limitedDrop")}</strong>}
              </>
            }
            actions={
              <>
                {state.auditPath !== null && (
                  <Link to={state.auditPath} className={LINK_BUTTON}>
                    {t("order.audit")}
                  </Link>
                )}
                {state.invoice && (
                  <a href={state.invoice.url} target="_blank" rel="noreferrer" className={LINK_BUTTON}>
                    {t("order.invoice", { number: state.invoice.number })}
                  </a>
                )}
              </>
            }
          />
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="flex min-w-0 flex-col gap-4">
              <ItemsPanel order={order} />
              <PaymentsPanel order={order} />
              <NotificationsPanel order={order} />
              <HistoryPanel order={order} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <SummaryPanel order={order} />
              <ShipmentPanel order={order} />
              <AddressesPanel order={order} />
              <RiskPanel risk={order.risk} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

interface OrderProps {
  order: OrderViewModel;
}

function SummaryPanel({ order }: OrderProps) {
  const { t, code } = useI18n();
  return (
    <Panel title={t("order.summary")}>
      <div className="flex flex-col gap-1.5">
        <CustomerFacts order={order} />
        <Facts
          rows={[
            [t("orders.created"), order.createdAt],
            [t("order.eshopId"), <span key="id" className="code">{order.eshopOrderId}</span>],
            [t("orders.route"), order.routingPath === null ? "–" : code("routingPath", order.routingPath)],
            ...(order.cancelReason === null
              ? []
              : [[t("order.cancelReason"), code("cancelReason", order.cancelReason)] as [string, string]]),
          ]}
        />
      </div>
    </Panel>
  );
}

function ShipmentPanel({ order }: OrderProps) {
  const { t, code } = useI18n();
  const { shipment } = order;
  return (
    <Panel title={t("order.shipment")} aside={code("carrier", order.carrierCode)}>
      {shipment === null ? (
        <p className="text-sm text-muted">{t("order.shipmentNone")}</p>
      ) : (
        <Facts
          rows={[
            [t("orders.status"), <Status key="status" group="shipmentStatus" value={shipment.status} />],
            [t("order.tracking"), <span key="tracking" className="code">{shipment.trackingNumber ?? "–"}</span>],
            [t("order.labelPrinted"), t(shipment.labelPrinted ? "common.yes" : "common.no")],
            [t("order.handedOverAt"), shipment.handedOverAt ?? "–"],
            [t("order.deliveredAt"), shipment.deliveredAt ?? "–"],
          ]}
        />
      )}
    </Panel>
  );
}

function NotificationsPanel({ order }: OrderProps) {
  const { t, code } = useI18n();
  return (
    <Panel title={t("order.notifications")} flush>
      {order.notifications.length === 0 ? (
        <p className="p-4 text-sm text-muted">{t("order.notificationsEmpty")}</p>
      ) : (
        <TableScroll label={t("order.notifications")}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{t("order.template")}</th>
                <th scope="col">{t("order.recipient")}</th>
                <th scope="col">{t("orders.status")}</th>
                <th scope="col">{t("order.sentAt")}</th>
              </tr>
            </thead>
            <tbody>
              {order.notifications.map((item) => (
                <tr key={item.id} data-testid="notification" className={item.failed ? "bg-danger-wash" : ""}>
                  <td>{code("template", item.template)}</td>
                  <td>
                    {item.recipient}
                    <span className="block text-[13px] text-muted">{code("channel", item.channel)}</span>
                  </td>
                  <td>
                    <Status group="notificationStatus" value={item.status} />
                    {item.errorDetail !== null && (
                      <span className="code block text-danger-strong">{item.errorDetail}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap">{item.sentAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </Panel>
  );
}

function HistoryPanel({ order }: OrderProps) {
  const { t, code } = useI18n();
  return (
    <Panel title={t("order.history")} flush>
      {order.history.length === 0 ? (
        <p className="p-4 text-sm text-muted">{t("common.none")}</p>
      ) : (
        <ol className="text-sm">
          {order.history.map((entry) => (
            <li
              key={entry.key}
              data-testid="history-entry"
              className="grid gap-x-4 border-b border-line px-4 py-2 last:border-b-0 sm:grid-cols-[11rem_1fr_auto]"
            >
              <span className="text-muted tabular-nums">{entry.occurredAt}</span>
              <span>
                {entry.newStatus === null ? (
                  code("auditAction", entry.action)
                ) : (
                  <>
                    {entry.oldStatus !== null && `${code("orderStatus", entry.oldStatus)} → `}
                    <strong>{code("orderStatus", entry.newStatus)}</strong>
                  </>
                )}
              </span>
              <span className="text-muted">{entry.bySystem ? t("common.system") : entry.actor}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
