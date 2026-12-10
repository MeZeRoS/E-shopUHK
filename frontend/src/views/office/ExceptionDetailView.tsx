import { useEffect, useRef } from "react";
import { Link } from "react-router";
import type { ContactDraft, ExceptionDetailState, ExceptionViewModel } from "../../presenters/ExceptionDetailPresenter";
import { useI18n } from "../common/i18nContext";
import { Banner, Button, Facts, Field, Loading, LoadError, PageHeader, Panel, SlaBadge, Status } from "../common/ui";
import { AddressesPanel, CustomerFacts, ItemsPanel, PaymentsPanel, RiskPanel } from "./orderPanels";

export interface ExceptionDetailViewProps {
  state: ExceptionDetailState;
  onRetry: () => void;
  onClaim: () => void;
  onRelease: () => void;
  onContactChange: (patch: Partial<ContactDraft>) => void;
  onContactSave: () => void;
  onApprove: () => void;
  onReasonChange: (reason: string) => void;
  onReject: () => void;
}

export function ExceptionDetailView(props: ExceptionDetailViewProps) {
  const { state } = props;
  const { t, m, code } = useI18n();
  const { exception } = state;
  return (
    <>
      <p className="mb-2 text-sm">
        <Link to="/exceptions" className="text-link">
          {t("detail.back")}
        </Link>
      </p>
      {exception === null ? (
        state.error ? (
          <LoadError error={state.error} onRetry={props.onRetry} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          <PageHeader
            title={t("detail.title", { order: exception.order.orderNumber })}
            meta={
              <>
                <strong className="text-ink">{code("exceptionType", exception.type)}</strong>
                <span data-testid="exception-status">
                  <Status group="exceptionStatus" value={exception.status} />
                </span>
                {exception.assigneeName !== null && (
                  <span>
                    {t("queue.assignee")}: <strong data-testid="assignee">{exception.assigneeName}</strong>
                  </span>
                )}
              </>
            }
          />
          <div className="mb-4 flex flex-col gap-2 empty:hidden">
            {state.error && <Banner kind="error">{m(state.error)}</Banner>}
            {state.notice && <Banner kind="success">{m(state.notice)}</Banner>}
          </div>
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-4">
              {exception.integrationErrors.length > 0 && <IntegrationErrors exception={exception} />}
              <RiskPanel risk={exception.order.risk} />
              <AddressesPanel order={exception.order} />
              <ItemsPanel order={exception.order} />
              <PaymentsPanel order={exception.order} />
            </div>
            <div className="flex min-w-0 flex-col gap-4 max-lg:order-first">
              <Decision {...props} exception={exception} />
              <CustomerHistory exception={exception} />
              <Contacts {...props} exception={exception} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

type SectionProps = ExceptionDetailViewProps & { exception: ExceptionViewModel };

function Decision({ state, exception, onClaim, onRelease, onApprove, onReasonChange, onReject }: SectionProps) {
  const { t, m } = useI18n();
  const isBusy = state.pending !== null;
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const { reasonError } = state;
  useEffect(() => {
    if (reasonError) reasonRef.current?.focus();
  }, [reasonError]);
  return (
    <Panel title={t("detail.decision")}>
      <Facts
        rows={[
          [t("detail.opened"), `${exception.createdAt}${exception.age === null ? "" : ` (${exception.age})`}`],
          [t("queue.sla"), <SlaBadge key="sla" dueAt={exception.slaDueAt} breached={exception.slaBreached} />],
          [t("orders.status"), <Status key="status" group="orderStatus" value={exception.order.status} />],
          ...(exception.resolvedAt === null ? [] : [[t("detail.resolved"), exception.resolvedAt] as [string, string]]),
          ...(exception.rejectionReason === null
            ? []
            : [[t("detail.rejectionReason"), exception.rejectionReason] as [string, string]]),
        ]}
      />
      {state.readOnlyReason && (
        <p className="mt-4 border-t border-line pt-3 text-sm font-medium" data-testid="read-only">
          {m(state.readOnlyReason)}
        </p>
      )}
      {state.canClaim && (
        <Button variant="primary" className="mt-3 w-full" disabled={isBusy} onClick={onClaim}>
          {t("detail.claim")}
        </Button>
      )}
      {state.canDecide && (
        <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
          <Button variant="primary" disabled={isBusy} onClick={onApprove}>
            {t("detail.approve")}
          </Button>
          <Button disabled={isBusy} onClick={onRelease}>
            {t("detail.release")}
          </Button>
          <form
            noValidate
            className="mt-2 flex flex-col gap-2 border-t border-line pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              onReject();
            }}
          >
            <Field label={t("detail.rejectionReason")} error={state.reasonError} hint={t("detail.rejectHint")}>
              {(field) => (
                <textarea
                  {...field}
                  ref={reasonRef}
                  className="control"
                  rows={3}
                  aria-required="true"
                  value={state.reason}
                  onChange={(event) => onReasonChange(event.target.value)}
                />
              )}
            </Field>
            <Button type="submit" variant="danger" disabled={isBusy}>
              {t("detail.reject")}
            </Button>
          </form>
        </div>
      )}
    </Panel>
  );
}

function CustomerHistory({ exception }: { exception: ExceptionViewModel }) {
  const { t } = useI18n();
  return (
    <Panel title={t("detail.history")}>
      {exception.isBlacklisted && (
        <div className="mb-3">
          <Banner kind="error">{t("detail.blacklisted")}</Banner>
        </div>
      )}
      <CustomerFacts order={exception.order} />
      <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-line pt-3 text-sm">
        <div className="flex flex-col-reverse justify-end">
          <dt className="text-muted">{t("detail.completedOrders")}</dt>
          <dd className="text-2xl font-semibold" data-testid="completed-orders">
            {exception.completedOrders}
          </dd>
        </div>
        <div className="flex flex-col-reverse justify-end">
          <dt className="text-muted">{t("detail.unclaimedCod")}</dt>
          <dd
            className={`text-2xl font-semibold ${exception.unclaimedCod > 0 ? "text-danger" : ""}`}
            data-testid="unclaimed-cod"
          >
            {exception.unclaimedCod}
          </dd>
        </div>
      </dl>
    </Panel>
  );
}

function Contacts({ state, exception, onContactChange, onContactSave }: SectionProps) {
  const { t, code } = useI18n();
  return (
    <Panel title={t("detail.contacts")}>
      {exception.contacts.length === 0 ? (
        <p className="text-sm text-muted">{t("detail.contactsEmpty")}</p>
      ) : (
        <ol className="flex flex-col gap-3 text-sm">
          {exception.contacts.map((entry) => (
            <li key={entry.key} data-testid="contact" className="border-l-3 border-line pl-3">
              <p className="font-semibold">
                {code("channel", entry.channel)} – {code("outcome", entry.outcome)}
              </p>
              {entry.note !== "" && <p className="break-words whitespace-pre-line">{entry.note}</p>}
              <p className="text-[13px] text-muted">
                {entry.timestamp}, {entry.author}
              </p>
            </li>
          ))}
        </ol>
      )}
      {state.canDecide && (
        <form
          className="mt-4 flex flex-col gap-3 border-t border-line pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            onContactSave();
          }}
        >
          <Field label={t("detail.contactChannel")}>
            {(field) => (
              <select
                {...field}
                className="control"
                value={state.contact.channel}
                onChange={(event) => onContactChange({ channel: event.target.value === "EMAIL" ? "EMAIL" : "PHONE" })}
              >
                <option value="PHONE">{code("channel", "PHONE")}</option>
                <option value="EMAIL">{code("channel", "EMAIL")}</option>
              </select>
            )}
          </Field>
          <Field label={t("detail.contactOutcome")}>
            {(field) => (
              <select
                {...field}
                className="control"
                value={state.contact.outcome}
                onChange={(event) => onContactChange({ outcome: event.target.value })}
              >
                {state.outcomes.map((outcome) => (
                  <option key={outcome} value={outcome}>
                    {code("outcome", outcome)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t("detail.contactNote")}>
            {(field) => (
              <textarea
                {...field}
                className="control"
                rows={2}
                value={state.contact.note}
                onChange={(event) => onContactChange({ note: event.target.value })}
              />
            )}
          </Field>
          <Button type="submit" disabled={state.pending !== null}>
            {t("detail.contactSave")}
          </Button>
        </form>
      )}
    </Panel>
  );
}

function IntegrationErrors({ exception }: { exception: ExceptionViewModel }) {
  const { t, code } = useI18n();
  return (
    <Panel title={t("detail.integrationErrors")}>
      <ul className="flex flex-col gap-3 text-sm">
        {exception.integrationErrors.map((item, index) => (
          <li key={`${item.jobType}-${index}`} data-testid="integration-error">
            <p>
              <strong>{code("jobType", item.jobType)}</strong>{" "}
              <span className="text-muted">{t("detail.integrationAttempts", { count: item.attempts })}</span>
            </p>
            <p className="code mt-1 rounded-[3px] bg-danger-wash px-3 py-2 break-words text-danger-strong">
              {item.lastError ?? t("detail.integrationNoMessage")}
            </p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
