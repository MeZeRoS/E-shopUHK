import { isMessageKey, type Message, type MessageKey } from "../i18n";
import { ApiError } from "../models/apiClient";

/** The server's `detail` is meant for developers, so only its `code` decides what people read. */
export function toErrorMessage(error: unknown, overrides: Partial<Record<string, MessageKey>> = {}): Message {
  if (!(error instanceof ApiError)) return { key: "error.unknown" };
  const override = overrides[error.code];
  if (override) return { key: override };
  const key = `error.${error.code}`;
  return { key: isMessageKey(key) ? key : "error.unknown" };
}

export function hasCode(error: unknown, code: string): error is ApiError {
  return error instanceof ApiError && error.code === code;
}

export function hasFieldError(error: unknown, field: string): boolean {
  return error instanceof ApiError && error.fieldErrors.some((item) => item.field === field);
}
