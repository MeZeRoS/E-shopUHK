import { NavLink } from "react-router";
import type { ShellViewProps } from "../common/OfficeShellView";
import { useI18n } from "../common/i18nContext";
import { Brand, LanguageSwitch } from "../common/ui";

export function TerminalShellView({ session, navigation, onLogout, children }: ShellViewProps) {
  const { t, m } = useI18n();
  return (
    <div className="terminal flex min-h-dvh flex-col bg-white" data-testid="terminal">
      <header className="terminal-bar flex flex-wrap items-center gap-x-5 bg-t-ink px-4 text-white">
        <span className="py-3 text-xl">
          <Brand />
        </span>
        <nav aria-label={t("nav.main")} className="flex flex-1 flex-wrap">
          {navigation.map((item, index) => (
            <NavLink
              key={item.path}
              to={item.path}
              className={({ isActive }) =>
                `flex items-center gap-2 px-4 py-3 whitespace-nowrap -outline-offset-4 ${isActive ? "bg-white font-bold text-t-ink" : "hover:bg-white/15"}`
              }
            >
              <Key>{`Alt+${index + 1}`}</Key>
              {t(item.label)}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center gap-3 py-2 text-base">
          <LanguageSwitch onDark />
          <span data-testid="current-user">{session.user?.fullName}</span>
          <button
            type="button"
            onClick={onLogout}
            disabled={session.loggingOut}
            className="min-h-9 rounded-[3px] border border-white/70 px-3 font-semibold hover:bg-white/15"
          >
            {t("session.logout")}
          </button>
        </div>
      </header>
      {session.error && (
        <p role="alert" className="bg-scan-error px-5 py-3 font-bold text-white">
          {m(session.error)}
        </p>
      )}
      {children}
    </div>
  );
}

export function Key({ children }: { children: string }) {
  return (
    <kbd className="inline-block rounded-[3px] border-2 border-current px-1.5 font-mono text-base leading-6 font-bold whitespace-nowrap">
      {children}
    </kbd>
  );
}
