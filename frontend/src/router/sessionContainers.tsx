import { useEffect, useSyncExternalStore } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router";
import { canAccess, homePath, navigationFor } from "../presenters/access";
import type { SessionState } from "../presenters/SessionPresenter";
import { useI18n } from "../views/common/i18nContext";
import { NoticePageView } from "../views/common/NoticePageView";
import { OfficeShellView } from "../views/common/OfficeShellView";
import { Button, Loading } from "../views/common/ui";
import { TerminalShellView } from "../views/warehouse/TerminalShellView";
import { useCurrentUser, UserContext, useServices } from "./services";

/** The session outlives every component, so it is not bound with usePresenter, which would dispose it. */
export function useSession(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(session.subscribe, session.getState);
}

/** Finds out who is signed in before any internal screen appears. */
export function SessionGate() {
  const { session } = useServices();
  const { t, m } = useI18n();
  const state = useSession();
  useEffect(() => {
    void session.restore();
  }, [session]);

  if (state.status === "loading") return <Loading />;
  if (state.status === "unavailable") {
    return (
      <NoticePageView title="session.unavailable" text={state.error ? m(state.error) : ""}>
        <Button variant="primary" onClick={() => void session.restore()}>
          {t("common.retry")}
        </Button>
      </NoticePageView>
    );
  }
  return <Outlet />;
}

export function RequireAccess() {
  const { user } = useSession();
  const { t } = useI18n();
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (!canAccess(user.role, location.pathname)) {
    return (
      <NoticePageView title="session.forbiddenTitle" text={t("session.forbiddenText")}>
        <HomeLink />
      </NoticePageView>
    );
  }
  return (
    <UserContext value={user}>
      <Outlet />
    </UserContext>
  );
}

function HomeLink() {
  const { t } = useI18n();
  return (
    <Link to="/" className="text-link">
      {t("session.goHome")}
    </Link>
  );
}

export function NotFoundPage() {
  const { t } = useI18n();
  return (
    <NoticePageView title="session.notFoundTitle" text={t("session.notFoundText")}>
      <HomeLink />
    </NoticePageView>
  );
}

export function HomeRedirect() {
  const { user } = useSession();
  return <Navigate to={user ? homePath(user.role) : "/login"} replace />;
}

export function OfficeLayout() {
  const { session } = useServices();
  const state = useSession();
  const user = useCurrentUser();
  return (
    <OfficeShellView session={state} navigation={navigationFor(user.role)} onLogout={() => void session.logout()}>
      <Outlet />
    </OfficeShellView>
  );
}

export function WarehouseLayout() {
  const { session } = useServices();
  const state = useSession();
  const user = useCurrentUser();
  return (
    <TerminalShellView session={state} navigation={navigationFor(user.role)} onLogout={() => void session.logout()}>
      <Outlet />
    </TerminalShellView>
  );
}
