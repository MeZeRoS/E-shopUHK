import type { CodConfirmState } from "../../presenters/CodConfirmPresenter";
import { useI18n } from "../common/i18nContext";
import { Banner, Button, LanguageSwitch, Loading, LoadError } from "../common/ui";

export interface CodConfirmViewProps {
  state: CodConfirmState;
  onConfirm: () => void;
  onRetry: () => void;
}

export function CodConfirmView({ state, onConfirm, onRetry }: CodConfirmViewProps) {
  const { t, m } = useI18n();
  return (
    <div className="flex min-h-dvh flex-col px-4 py-4">
      <title>{t("cod.title")}</title>
      <div className="self-end text-sm">
        <LanguageSwitch />
      </div>
      <main className="panel mx-auto my-auto w-full max-w-md p-6 sm:p-8">
        {state.phase === "loading" && <Loading />}
        {state.phase === "failed" && state.error && (
          <>
            <h1 className="mb-4 text-2xl font-semibold">{t("cod.failed")}</h1>
            <LoadError error={state.error} onRetry={onRetry} />
          </>
        )}
        {state.phase === "invalid" && (
          <div role="status">
            <h1 className="text-2xl font-semibold">{t("cod.invalid")}</h1>
            <p className="mt-3 text-muted">{t("cod.invalidText")}</p>
          </div>
        )}
        {state.phase === "confirmed" && (
          <div role="status">
            <h1 className="text-2xl font-semibold text-ok">{t("cod.thanks")}</h1>
            <p className="mt-3 text-muted">{t("cod.thanksText")}</p>
            <Summary state={state} />
          </div>
        )}
        {state.phase === "ready" && (
          <>
            <h1 className="text-2xl font-semibold">{t("cod.title")}</h1>
            <p className="mt-3 text-muted">{t("cod.intro")}</p>
            <Summary state={state} />
            {state.error && (
              <div className="mt-4">
                <Banner kind="error">{m(state.error)}</Banner>
              </div>
            )}
            <Button
              variant="primary"
              className="mt-5 min-h-12 w-full text-base"
              disabled={state.confirming}
              onClick={onConfirm}
            >
              {t(state.confirming ? "cod.confirming" : "cod.confirm")}
            </Button>
            <p className="mt-3 text-center text-sm text-muted">
              {t("cod.expires")}: {state.expiresAt}
            </p>
          </>
        )}
      </main>
    </div>
  );
}

function Summary({ state }: { state: CodConfirmState }) {
  const { t } = useI18n();
  return (
    <dl className="mt-5 grid gap-4 border-y border-line py-4 sm:grid-cols-2">
      <div>
        <dt className="text-sm text-muted">{t("cod.order")}</dt>
        <dd className="code text-lg font-semibold">{state.orderNumber}</dd>
      </div>
      <div>
        <dt className="text-sm text-muted">{t("cod.amount")}</dt>
        <dd className="text-lg font-semibold">{state.amount}</dd>
      </div>
    </dl>
  );
}
