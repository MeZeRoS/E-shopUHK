/** Remembers the chosen UI language. Storage may be blocked, then the choice lasts until reload. */
export interface LanguageStore {
  read(): string | null;
  write(language: string): void;
}

const KEY = "orderhub.language";

export class BrowserLanguageStore implements LanguageStore {
  public read(): string | null {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  }

  public write(language: string): void {
    try {
      localStorage.setItem(KEY, language);
    } catch {
      // Nothing to do, see above.
    }
  }
}
