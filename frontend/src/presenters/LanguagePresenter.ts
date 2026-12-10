import { isLanguage, type Language } from "../i18n";
import type { LanguageStore } from "../models/languageStore";
import { BasePresenter } from "./BasePresenter";

export interface LanguageState {
  language: Language;
}

export class LanguagePresenter extends BasePresenter<LanguageState> {
  public constructor(private readonly store: LanguageStore) {
    const saved = store.read();
    super({ language: isLanguage(saved) ? saved : "cs" });
  }

  public setLanguage(language: Language): void {
    this.store.write(language);
    this.setState({ language });
  }
}
