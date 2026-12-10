import { createContext, useContext } from "react";
import {
  type CodeGroup,
  type Language,
  type Message,
  type MessageKey,
  type MessageParams,
  translate,
  translateCode,
} from "../../i18n";

export interface Translator {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: MessageKey, params?: MessageParams) => string;
  /** Translates a message from a presenter's state. */
  m: (message: Message) => string;
  /** Translates an API literal, or shows it as it is when it is unknown. */
  code: (group: CodeGroup, code: string) => string;
}

export function createTranslator(language: Language, setLanguage: Translator["setLanguage"]): Translator {
  return {
    language,
    setLanguage,
    t: (key, params) => translate(language, key, params),
    m: (message) => translate(language, message.key, message.params),
    code: (group, code) => translateCode(language, group, code),
  };
}

export const I18nContext = createContext<Translator>(createTranslator("cs", () => undefined));

export function useI18n(): Translator {
  return useContext(I18nContext);
}
