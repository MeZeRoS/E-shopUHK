import type { ReactNode } from "react";
import { NavLink } from "react-router";
import type { NavItem } from "../../presenters/access";
import type { SessionState } from "../../presenters/SessionPresenter";
import { useI18n } from "./i18nContext";
import { Banner, Brand, LanguageSwitch } from "./ui";

export interface ShellViewProps {
  session: SessionState;
  navigation: readonly NavItem[];
  onLogout: () => void;
  children: ReactNode;
}

export function OfficeShellView({ session, navigation, onLogout, children }: ShellViewProps) {
  const { t, m, code } = useI18n();
  return (
    <div className="min-h-dvh">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-white focus:px-4 focus:py-2 focus:text-ink"
      >
        {t("common.skipToContent")}
      </a>
      <header className="bg-ink text-sm text-white [&_:focus-visible]:outline-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-6 px-4 sm:px-6">
          <div className="py-3 text-base">
            <Brand />
          </div>
          <nav
            aria-label={t("nav.main")}
            className="order-last -mx-1 flex w-full overflow-x-auto lg:order-none lg:w-auto lg:flex-1"
          >
            {navigation.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                className={({ isActive }) =>
                  `border-b-3 px-3 py-3 whitespace-nowrap -outline-offset-4 ${isActive ? "border-[var(--terminal-shelf)] font-semibold" : "border-transparent text-[#c9d4d9] hover:text-white"}`
                }
              >
                {t(item.label)}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 py-2">
            <LanguageSwitch onDark />
            {session.user && (
              <span className="hidden text-right leading-tight sm:block" data-testid="current-user">
                <span className="block font-semibold">{session.user.fullName}</span>
                <span className="block text-[13px] text-[#c9d4d9]">{code("role", session.user.role)}</span>
              </span>
            )}
            <button
              type="button"
              onClick={onLogout}
              disabled={session.loggingOut}
              className="min-h-8 rounded-[3px] border border-[#8fa1a9] px-3 font-semibold hover:bg-white/15"
            >
              {t("session.logout")}
            </button>
          </div>
        </div>
      </header>
      <main id="content" tabIndex={-1} className="mx-auto max-w-[1440px] px-4 py-5 outline-none sm:px-6">
        {session.error && (
          <div className="mb-4">
            <Banner kind="error">{m(session.error)}</Banner>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
