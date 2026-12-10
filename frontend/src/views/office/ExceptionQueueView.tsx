import { Link } from "react-router";
import type { ExceptionQueueRow, ExceptionQueueState } from "../../presenters/ExceptionQueuePresenter";
import { useI18n } from "../common/i18nContext";
import { Banner, Button, Empty, Loading, PageHeader, Pager, SlaBadge, Status, TableScroll } from "../common/ui";

export interface ExceptionQueueViewProps {
  state: ExceptionQueueState;
  onClaim: (id: string) => void;
  onRefresh: () => void;
  onPage: (page: number) => void;
}

export function ExceptionQueueView({ state, onClaim, onRefresh, onPage }: ExceptionQueueViewProps) {
  const { t, m } = useI18n();
  return (
    <>
      <PageHeader
        title={t("queue.title")}
        meta={
          <>
            {state.breachedCount > 0 && (
              <span className="font-semibold text-danger">{t("queue.breached", { count: state.breachedCount })}</span>
            )}
            {state.refreshedAt !== null && <span>{t("queue.refreshed", { time: state.refreshedAt })}</span>}
          </>
        }
        actions={<Button onClick={onRefresh}>{t("queue.refresh")}</Button>}
      />
      <div className="flex flex-col gap-3">
        {state.readOnly && <Banner kind="info">{t("queue.readOnly")}</Banner>}
        {state.error && (
          <Banner kind="error">
            {m(state.error)} {state.rows.length > 0 && t("queue.stale")}
          </Banner>
        )}
        <div className="panel">
          {state.loading && <Loading />}
          {!state.loading && state.rows.length === 0 && state.error === null && (
            <Empty title={t("queue.empty")}>{t("queue.emptyText")}</Empty>
          )}
          {state.rows.length > 0 && (
            <TableScroll label={t("queue.title")}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">{t("queue.order")}</th>
                    <th scope="col">{t("queue.type")}</th>
                    <th scope="col">{t("queue.sla")}</th>
                    <th scope="col">{t("queue.age")}</th>
                    <th scope="col" className="num">
                      {t("queue.score")}
                    </th>
                    <th scope="col" className="num">
                      {t("queue.amount")}
                    </th>
                    <th scope="col">{t("queue.assignee")}</th>
                    <th scope="col">
                      <span className="sr-only">{t("queue.action")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {state.rows.map((row) => (
                    <QueueRow key={row.id} row={row} claimingId={state.claimingId} onClaim={onClaim} />
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
          {!state.loading && <Pager pager={state.pager} onPage={onPage} />}
        </div>
      </div>
    </>
  );
}

function QueueRow({
  row,
  claimingId,
  onClaim,
}: {
  row: ExceptionQueueRow;
  claimingId: string | null;
  onClaim: (id: string) => void;
}) {
  const { t, code } = useI18n();
  const path = `/exceptions/${row.id}`;
  return (
    <tr
      data-testid="exception-row"
      data-order={row.orderNumber}
      className={row.slaBreached ? "bg-breached-row [&>td:first-child]:shadow-[inset_4px_0_0_var(--sla-breached)]" : ""}
    >
      <td>
        <Link to={path} className="text-link code whitespace-nowrap">
          {row.orderNumber}
        </Link>
      </td>
      <td className="whitespace-nowrap">{code("exceptionType", row.type)}</td>
      <td>
        <SlaBadge dueAt={row.slaDueAt} breached={row.slaBreached} />
      </td>
      <td className="whitespace-nowrap" title={row.createdAt}>
        {row.age}
      </td>
      <td className="num">{row.riskScore}</td>
      <td className="num">{row.total}</td>
      <td className="whitespace-nowrap">
        {row.isMine ? (
          <strong>{t("queue.mine")}</strong>
        ) : (
          (row.assigneeName ?? <Status group="exceptionStatus" value={row.status} />)
        )}
      </td>
      <td className="num">
        {row.canClaim ? (
          <Button
            variant="primary"
            disabled={claimingId !== null}
            aria-label={t("queue.claimOrder", { order: row.orderNumber })}
            onClick={() => onClaim(row.id)}
          >
            {t(claimingId === row.id ? "queue.claiming" : "queue.claim")}
          </Button>
        ) : (
          <Link
            to={path}
            className="text-link inline-block px-3.5 py-2"
            aria-label={t("queue.openOrder", { order: row.orderNumber })}
          >
            {t("queue.open")}
          </Link>
        )}
      </td>
    </tr>
  );
}
