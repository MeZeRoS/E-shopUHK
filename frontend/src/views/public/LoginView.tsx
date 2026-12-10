import type { LoginState } from "../../presenters/LoginPresenter";
import { useI18n } from "../common/i18nContext";
import { Banner, Brand, Button, Field, LanguageSwitch } from "../common/ui";

export interface LoginViewProps {
  state: LoginState;
  sessionExpired: boolean;
  onEmail: (value: string) => void;
  onPassword: (value: string) => void;
  onSubmit: () => void;
}

export function LoginView({ state, sessionExpired, onEmail, onPassword, onSubmit }: LoginViewProps) {
  const { t, m } = useI18n();
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(18rem,5fr)_7fr]">
      <title>{`${t("login.title")} · OrderHub`}</title>
      <div className="flex flex-col justify-between gap-6 bg-ink px-6 py-5 text-white lg:px-10 lg:py-10">
        <p className="text-xl">
          <Brand />
        </p>
        <p className="max-w-[22ch] text-[#c9d4d9] lg:text-2xl lg:leading-snug">{t("login.subtitle")}</p>
      </div>
      <main className="flex flex-col px-6 py-6 lg:px-16 lg:py-10">
        <div className="self-end text-sm">
          <LanguageSwitch />
        </div>
        <form
          noValidate
          className="my-auto flex w-full max-w-sm flex-col gap-4 py-8"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <h1 className="text-2xl font-semibold">{t("login.title")}</h1>
          {state.error ? (
            <Banner kind="error">{m(state.error)}</Banner>
          ) : (
            sessionExpired && <Banner kind="warning">{t("login.expired")}</Banner>
          )}
          <Field label={t("login.email")} error={state.emailError}>
            {(field) => (
              <input
                {...field}
                className="control"
                type="email"
                name="email"
                autoComplete="username"
                autoFocus
                value={state.email}
                onChange={(event) => onEmail(event.target.value)}
              />
            )}
          </Field>
          <Field label={t("login.password")} error={state.passwordError}>
            {(field) => (
              <input
                {...field}
                className="control"
                type="password"
                name="password"
                autoComplete="current-password"
                value={state.password}
                onChange={(event) => onPassword(event.target.value)}
              />
            )}
          </Field>
          <Button type="submit" variant="primary" disabled={state.submitting}>
            {t(state.submitting ? "login.submitting" : "login.submit")}
          </Button>
        </form>
      </main>
    </div>
  );
}
