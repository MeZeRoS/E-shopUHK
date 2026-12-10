import { type ReactNode, useEffect, useMemo } from "react";
import { createBrowserRouter, RouterProvider } from "react-router";
import { LanguagePresenter } from "../presenters/LanguagePresenter";
import { usePresenter } from "../presenters/usePresenter";
import { createTranslator, I18nContext } from "../views/common/i18nContext";
import { routes } from "./routes";
import { type Services, ServicesContext, useServices } from "./services";

const router = createBrowserRouter(routes);

export function App({ services }: { services: Services }) {
  return (
    <ServicesContext value={services}>
      <LanguageProvider>
        <RouterProvider router={router} />
      </LanguageProvider>
    </ServicesContext>
  );
}

function LanguageProvider({ children }: { children: ReactNode }) {
  const { languageStore } = useServices();
  const [{ language }, presenter] = usePresenter(() => new LanguagePresenter(languageStore));
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const translator = useMemo(
    () => createTranslator(language, (next) => presenter.setLanguage(next)),
    [language, presenter],
  );
  return <I18nContext value={translator}>{children}</I18nContext>;
}
