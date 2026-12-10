import { cs } from "./cs";
import { en } from "./en";

export type MessageKey = keyof typeof cs;
export type Dictionary = Record<MessageKey, string>;
export type Language = "cs" | "en";
export type MessageParams = Record<string, string | number>;

/** Presenters put messages into their state untranslated, so the language can change at any time. */
export interface Message {
  key: MessageKey;
  params?: MessageParams;
}

export type CodeGroup =
  | "orderStatus"
  | "exceptionStatus"
  | "exceptionType"
  | "paymentMethod"
  | "paymentStatus"
  | "routingPath"
  | "cancelReason"
  | "shipmentStatus"
  | "notificationStatus"
  | "template"
  | "channel"
  | "outcome"
  | "carrier"
  | "packaging"
  | "jobType"
  | "auditAction"
  | "entity"
  | "role"
  | "country";

const dictionaries: Record<Language, Dictionary> = { cs, en };

export const LANGUAGES: readonly Language[] = ["cs", "en"];

export function isLanguage(value: unknown): value is Language {
  return value === "cs" || value === "en";
}

export function isMessageKey(value: string): value is MessageKey {
  return Object.hasOwn(cs, value);
}

export function translate(language: Language, key: MessageKey, params: MessageParams = {}): string {
  return dictionaries[language][key].replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
}

/** Translates an API enum literal. An unknown one is shown as it is. */
export function translateCode(language: Language, group: CodeGroup, code: string): string {
  const key = `${group}.${code}`;
  return isMessageKey(key) ? translate(language, key) : code;
}
