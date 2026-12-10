import { useEffect } from "react";
import { Navigate, useLocation, useParams } from "react-router";
import { pathAfterLogin } from "../presenters/access";
import { CodConfirmPresenter } from "../presenters/CodConfirmPresenter";
import { LoginPresenter } from "../presenters/LoginPresenter";
import { usePresenter } from "../presenters/usePresenter";
import { CodConfirmView } from "../views/public/CodConfirmView";
import { LoginView } from "../views/public/LoginView";
import { useServices } from "./services";
import { useSession } from "./sessionContainers";

function requestedPath(state: unknown): string | null {
  return typeof state === "object" && state !== null && "from" in state && typeof state.from === "string"
    ? state.from
    : null;
}

export function LoginContainer() {
  const services = useServices();
  const session = useSession();
  const location = useLocation();
  const [state, presenter] = usePresenter(() => new LoginPresenter(services.session));
  if (session.user) return <Navigate to={pathAfterLogin(session.user.role, requestedPath(location.state))} replace />;
  return (
    <LoginView
      state={state}
      sessionExpired={session.expired}
      onEmail={(value) => presenter.setEmail(value)}
      onPassword={(value) => presenter.setPassword(value)}
      onSubmit={() => void presenter.submit()}
    />
  );
}

export function CodConfirmContainer() {
  const { token = "" } = useParams();
  return <CodConfirm key={token} token={token} />;
}

function CodConfirm({ token }: { token: string }) {
  const { cod } = useServices();
  const [state, presenter] = usePresenter(() => new CodConfirmPresenter(cod, token));
  useEffect(() => {
    void presenter.load();
    return () => presenter.stop();
  }, [presenter]);
  return (
    <CodConfirmView state={state} onConfirm={() => void presenter.confirm()} onRetry={() => void presenter.load()} />
  );
}
