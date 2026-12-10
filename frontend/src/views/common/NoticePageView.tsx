import type { ReactNode } from "react";
import type { MessageKey } from "../../i18n";
import { useI18n } from "./i18nContext";
import { Brand } from "./ui";

/** A page that only says one thing: no access, not found, server down. */
export function NoticePageView({ title, text, children }: { title: MessageKey; text: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 px-6 py-10">
      <title>{`${t(title)} · OrderHub`}</title>
      <p className="mb-4">
        <span className="rounded-[3px] bg-ink px-3 py-2 text-white">
          <Brand />
        </span>
      </p>
      <h1 className="text-2xl font-semibold">{t(title)}</h1>
      <p className="text-muted">{text}</p>
      <div className="mt-2">{children}</div>
    </main>
  );
}
