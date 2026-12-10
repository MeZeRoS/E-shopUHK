import { useEffect } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { AdminConfigPresenter } from "../presenters/AdminConfigPresenter";
import { AuditPresenter } from "../presenters/AuditPresenter";
import { ExceptionDetailPresenter } from "../presenters/ExceptionDetailPresenter";
import { ExceptionQueuePresenter } from "../presenters/ExceptionQueuePresenter";
import { KpiPresenter } from "../presenters/KpiPresenter";
import { OrderDetailPresenter } from "../presenters/OrderDetailPresenter";
import { OrdersPresenter } from "../presenters/OrdersPresenter";
import { usePresenter } from "../presenters/usePresenter";
import { AdminConfigView } from "../views/admin/AdminConfigView";
import { AuditView } from "../views/admin/AuditView";
import { ExceptionDetailView } from "../views/office/ExceptionDetailView";
import { ExceptionQueueView } from "../views/office/ExceptionQueueView";
import { KpiView } from "../views/office/KpiView";
import { OrderDetailView } from "../views/office/OrderDetailView";
import { OrdersView } from "../views/office/OrdersView";
import { useCurrentUser, useServices } from "./services";

/** Loads when the screen appears and ignores late answers after it is gone. */
function useLoad(presenter: { load: () => Promise<void>; stop: () => void }): void {
  useEffect(() => {
    void presenter.load();
    return () => presenter.stop();
  }, [presenter]);
}

export function ExceptionQueueContainer() {
  const { exceptions } = useServices();
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [state, presenter] = usePresenter(() => new ExceptionQueuePresenter(exceptions, user));
  useEffect(() => {
    presenter.start();
    return () => presenter.stop();
  }, [presenter]);

  const claim = async (id: string) => {
    if (await presenter.claim(id)) await navigate(`/exceptions/${id}`);
  };
  return (
    <ExceptionQueueView
      state={state}
      onClaim={(id) => void claim(id)}
      onRefresh={() => void presenter.refresh()}
      onPage={(page) => void presenter.goToPage(page)}
    />
  );
}

export function ExceptionDetailContainer() {
  const { id = "" } = useParams();
  return <ExceptionDetail key={id} id={id} />;
}

function ExceptionDetail({ id }: { id: string }) {
  const { exceptions } = useServices();
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [state, presenter] = usePresenter(() => new ExceptionDetailPresenter(exceptions, id, user));
  useLoad(presenter);

  const release = async () => {
    if (await presenter.release()) await navigate("/exceptions");
  };
  return (
    <ExceptionDetailView
      state={state}
      onRetry={() => void presenter.load()}
      onClaim={() => void presenter.claim()}
      onRelease={() => void release()}
      onContactChange={(patch) => presenter.setContact(patch)}
      onContactSave={() => void presenter.addContact()}
      onApprove={() => void presenter.approve()}
      onReasonChange={(reason) => presenter.setReason(reason)}
      onReject={() => void presenter.reject()}
    />
  );
}

export function OrdersContainer() {
  const { orders } = useServices();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [state, presenter] = usePresenter(() => new OrdersPresenter(orders, params.toString()));
  useLoad(presenter);
  useEffect(() => {
    void navigate({ search: state.urlQuery }, { replace: true });
  }, [navigate, state.urlQuery]);
  return (
    <OrdersView
      state={state}
      onFilter={(patch) => void presenter.setFilter(patch)}
      onSearchChange={(search) => presenter.setSearch(search)}
      onSearch={() => void presenter.applySearch()}
      onClear={() => void presenter.clearFilters()}
      onPage={(page) => void presenter.goToPage(page)}
      onRetry={() => void presenter.load()}
    />
  );
}

export function OrderDetailContainer() {
  const { id = "" } = useParams();
  return <OrderDetail key={id} id={id} />;
}

function OrderDetail({ id }: { id: string }) {
  const { orders } = useServices();
  const user = useCurrentUser();
  const [state, presenter] = usePresenter(() => new OrderDetailPresenter(orders, id, user));
  useLoad(presenter);
  return <OrderDetailView state={state} onRetry={() => void presenter.load()} />;
}

export function KpiContainer() {
  const { kpi } = useServices();
  const [state, presenter] = usePresenter(() => new KpiPresenter(kpi));
  useLoad(presenter);
  return (
    <KpiView
      state={state}
      onPreset={(preset) => void presenter.selectPreset(preset)}
      onRange={(patch) => void presenter.setRange(patch)}
      onInspectDay={(date) => presenter.inspectDay(date)}
      onRetry={() => void presenter.load()}
    />
  );
}

export function AdminConfigContainer() {
  const { config } = useServices();
  const [state, presenter] = usePresenter(() => new AdminConfigPresenter(config));
  useLoad(presenter);
  return (
    <AdminConfigView
      state={state}
      onRetry={() => void presenter.load()}
      onRule={(code, patch) => presenter.setRule(code, patch)}
      onRuleParameter={(code, field, value) => presenter.setRuleParameter(code, field, value)}
      onSaveRule={(code) => void presenter.saveRule(code)}
      onSettings={(patch) => presenter.setSettings(patch)}
      onToggleDay={(day) => presenter.toggleDay(day)}
      onSaveSettings={() => void presenter.saveSettings()}
    />
  );
}

export function AuditContainer() {
  const { audit } = useServices();
  const [params] = useSearchParams();
  const [state, presenter] = usePresenter(() => new AuditPresenter(audit, params.get("search") ?? ""));
  useLoad(presenter);
  return (
    <AuditView
      state={state}
      onEntity={(entityName) => void presenter.setEntityName(entityName)}
      onSearchChange={(search) => presenter.setSearch(search)}
      onSearch={() => void presenter.applySearch()}
      onPage={(page) => void presenter.goToPage(page)}
      onRetry={() => void presenter.load()}
    />
  );
}
