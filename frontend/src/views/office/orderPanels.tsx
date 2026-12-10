import type { OrderViewModel, RiskViewModel } from "../../presenters/orderViewModel";
import { useI18n } from "../common/i18nContext";
import { Facts, Panel, Status, TableScroll } from "../common/ui";

/** Parts of an order that the order detail and the exception detail share. */
interface OrderProps {
  order: OrderViewModel;
}

export function ItemsPanel({ order }: OrderProps) {
  const { t } = useI18n();
  return (
    <Panel title={t("order.items")} flush>
      <TableScroll label={t("order.items")}>
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">{t("order.product")}</th>
              <th scope="col">{t("order.ean")}</th>
              <th scope="col">{t("order.location")}</th>
              <th scope="col" className="num">
                {t("order.picked")}
              </th>
              <th scope="col" className="num">
                {t("order.unitPrice")}
              </th>
              <th scope="col" className="num">
                {t("order.quantity")}
              </th>
              <th scope="col" className="num">
                {t("order.lineTotal")}
              </th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((item) => (
              <tr key={item.id}>
                <td>
                  <span className="block font-medium">{item.name}</span>
                  <span className="code text-muted">{item.sku}</span>
                </td>
                <td className="code">{item.ean}</td>
                <td className="code whitespace-nowrap">{item.location}</td>
                <td className="num">{item.picked}</td>
                <td className="num">{item.unitPrice}</td>
                <td className="num">{item.quantity}</td>
                <td className="num">{item.lineTotal}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={6} className="num">
                {t("order.total")}
              </th>
              <td className="num font-semibold" data-testid="order-total">
                {order.total}
              </td>
            </tr>
          </tfoot>
        </table>
      </TableScroll>
    </Panel>
  );
}

export function AddressesPanel({ order }: OrderProps) {
  const { t, code } = useI18n();
  const show = (field: string, value: string) => (field === "country" ? code("country", value) : value);
  return (
    <Panel
      title={t("order.addresses")}
      flush
      aside={
        order.addressesDiffer ? (
          <strong className="text-warn">{t("order.addressesDiffer")}</strong>
        ) : (
          t("order.addressesSame")
        )
      }
    >
      <table className="data-table" data-testid="addresses">
        <thead>
          <tr>
            <td className="border-b border-line bg-sunken" />
            <th scope="col">{t("order.shippingAddress")}</th>
            <th scope="col">{t("order.billingAddress")}</th>
          </tr>
        </thead>
        <tbody>
          {order.addresses.map((row) => (
            <tr key={row.field} data-differs={row.differs} className={row.differs ? "bg-warn-wash" : ""}>
              <th scope="row" className="!bg-transparent">
                {t(`order.field.${row.field}`)}
                {row.differs && <span className="block font-semibold text-warn">{t("order.differs")}</span>}
              </th>
              <td className={row.differs ? "font-semibold" : ""}>{show(row.field, row.shipping)}</td>
              <td className={row.differs ? "font-semibold" : ""}>{show(row.field, row.billing)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

export function CustomerFacts({ order }: OrderProps) {
  const { t } = useI18n();
  return (
    <Facts
      rows={[
        [t("order.customer"), <strong key="name">{order.customer.name}</strong>],
        [t("login.email"), order.customer.email],
        [t("order.phone"), order.customer.phone],
      ]}
    />
  );
}

export function PaymentsPanel({ order }: OrderProps) {
  const { t, code } = useI18n();
  return (
    <Panel title={t("order.payments")} aside={code("paymentMethod", order.paymentMethod)} flush>
      {order.payments.length === 0 ? (
        <p className="p-4 text-sm text-muted">{t("order.paymentsEmpty")}</p>
      ) : (
        <TableScroll label={t("order.payments")}>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{t("orders.status")}</th>
                <th scope="col" className="num">
                  {t("orders.amount")}
                </th>
                <th scope="col">{t("order.receivedAt")}</th>
                <th scope="col">{t("order.externalId")}</th>
              </tr>
            </thead>
            <tbody>
              {order.payments.map((payment) => (
                <tr key={payment.id} className={payment.needsAttention ? "bg-danger-wash" : ""}>
                  <td>
                    <Status group="paymentStatus" value={payment.status} />
                  </td>
                  <td className="num font-semibold">{payment.amount}</td>
                  <td className="whitespace-nowrap">{payment.receivedAt}</td>
                  <td className="code">{payment.externalId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </Panel>
  );
}

export function RiskPanel({ risk }: { risk: RiskViewModel | null }) {
  const { t, code } = useI18n();
  return (
    <Panel
      title={t("detail.risk")}
      flush
      aside={risk && <>{t("detail.riskVersion", { version: risk.rulesVersion })}</>}
    >
      {risk === null ? (
        <p className="p-4 text-sm text-muted">{t("detail.riskNone")}</p>
      ) : (
        <div data-testid="risk">
          <p className="flex flex-wrap items-baseline gap-x-3 px-4 pt-3 pb-2">
            <span className="text-sm text-muted">{t("detail.riskScore")}</span>
            <strong className="text-3xl font-semibold" data-testid="risk-score">
              {risk.score}
            </strong>
            <span className="text-sm">{code("routingPath", risk.routingPath)}</span>
          </p>
          {risk.rules.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted">{t("detail.riskNoRules")}</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">{t("detail.riskRule")}</th>
                  <th scope="col" className="num">
                    {t("detail.riskPoints")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {risk.rules.map((rule) => (
                  <tr key={rule.code} data-testid="risk-rule" data-rule={rule.code}>
                    <td>
                      <span className="code mr-3 font-semibold">{rule.code}</span>
                      {rule.description}
                    </td>
                    <td className="num font-semibold">{rule.points}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" className="!whitespace-normal">
                    {t("detail.riskTotal")}
                    {risk.capped && (
                      <span className="ml-2 font-normal">{t("detail.riskCapped", { score: risk.score })}</span>
                    )}
                  </th>
                  <td className="num font-semibold" data-testid="risk-total">
                    {risk.pointsTotal}
                  </td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      )}
    </Panel>
  );
}
