import type { AuditState } from "../../presenters/AuditPresenter";
import { useI18n } from "../common/i18nContext";
import { Button, Empty, Field, Loading, LoadError, PageHeader, Pager, TableScroll } from "../common/ui";

/** There are no callbacks for editing or deleting, and there must never be any (NFR-10). */
export interface AuditViewProps {
  state: AuditState;
  onEntity: (entityName: string) => void;
  onSearchChange: (search: string) => void;
  onSearch: () => void;
  onPage: (page: number) => void;
  onRetry: () => void;
}

export function AuditView({ state, onEntity, onSearchChange, onSearch, onPage, onRetry }: AuditViewProps) {
  const { t, code } = useI18n();
  return (
    <>
      <PageHeader
        title={t("audit.title")}
        meta={
          <>
            <span>{t("audit.intro")}</span>
            <span>{t(state.oldestFirst ? "audit.oldestFirst" : "audit.newestFirst")}</span>
          </>
        }
      />
      <form
        role="search"
        className="panel mb-3 flex flex-wrap items-end gap-3 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <Field label={t("audit.entity")} className="w-48">
          {(field) => (
            <select
              {...field}
              className="control"
              value={state.entityName}
              onChange={(event) => onEntity(event.target.value)}
            >
              <option value="">{t("common.all")}</option>
              {state.entities.map((entity) => (
                <option key={entity} value={entity}>
                  {code("entity", entity)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t("audit.search")} className="w-80 max-w-full">
          {(field) => (
            <input
              {...field}
              className="control"
              type="search"
              value={state.search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          )}
        </Field>
        <Button type="submit" variant="primary">
          {t("common.search")}
        </Button>
      </form>
      {state.error && <LoadError error={state.error} onRetry={onRetry} />}
      {state.error === null && (
        <div className="panel" aria-busy={state.loading}>
          {state.loading && state.rows.length === 0 && <Loading />}
          {!state.loading && state.rows.length === 0 && <Empty title={t("audit.empty")} />}
          {state.rows.length > 0 && (
            <TableScroll label={t("audit.title")}>
              <table className={`data-table [&_td]:align-top ${state.loading ? "opacity-60" : ""}`}>
                <thead>
                  <tr>
                    <th scope="col">{t("audit.time")}</th>
                    <th scope="col">{t("audit.actor")}</th>
                    <th scope="col">{t("audit.action")}</th>
                    <th scope="col">{t("audit.entity")}</th>
                    <th scope="col">{t("audit.changes")}</th>
                  </tr>
                </thead>
                <tbody>
                  {state.rows.map((row) => (
                    <tr key={row.id} data-testid="audit-row" data-action={row.action}>
                      <td className="whitespace-nowrap">{row.occurredAt}</td>
                      <td className="whitespace-nowrap">
                        {row.actorName ?? <span className="text-muted">{t("common.system")}</span>}
                      </td>
                      <td className="font-medium">{code("auditAction", row.action)}</td>
                      <td>
                        {code("entity", row.entityName)}
                        <span className="code block text-[13px] break-all text-muted">{row.entityId}</span>
                        {row.correlationId !== null && (
                          <span className="block text-[13px] break-all text-muted">
                            {t("audit.correlation")}: <span className="code">{row.correlationId}</span>
                          </span>
                        )}
                      </td>
                      <td className="min-w-72">
                        {row.changes.length === 0
                          ? "–"
                          : row.changes.map((change) => (
                              <p key={change.key} className="break-words">
                                <span className="text-muted">{change.key}: </span>
                                {change.before !== null && (
                                  <>
                                    <span className="sr-only">{t("audit.before")} </span>
                                    <del className="text-muted">{change.before}</del>
                                    {change.after !== null && " → "}
                                  </>
                                )}
                                {change.after !== null && (
                                  <>
                                    <span className="sr-only">{t("audit.after")} </span>
                                    <strong className="font-semibold">{change.after}</strong>
                                  </>
                                )}
                              </p>
                            ))}
                      </td>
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
