/** Formatting shared by both languages: Czech notation, CZK and Europe/Prague time (NFR-11). */

const NBSP = " ";
const TIME_ZONE = "Europe/Prague";
const MINUTE_MS = 60_000;

export type Clock = () => number;

function group(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+$)/g, NBSP);
}

/** Reads a decimal string as whole hellers, so sums are exact. Returns null when it is not a number. */
export function parseMoney(value: string): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, sign, whole = "0", fraction = ""] = match;
  const hellers = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return sign === "-" ? -hellers : hellers;
}

/** `"1234.50"` → `1 234,50 Kč` with non-breaking spaces. */
export function formatMoney(value: string | bigint): string {
  const hellers = typeof value === "bigint" ? value : parseMoney(value);
  if (hellers === null) return String(value);
  const digits = (hellers < 0n ? -hellers : hellers).toString().padStart(3, "0");
  return `${hellers < 0n ? "-" : ""}${group(digits.slice(0, -2))},${digits.slice(-2)}${NBSP}Kč`;
}

/** Reads what a person types (`2 500,5`) and returns the API form (`2500.50`), or null. */
export function parseMoneyInput(input: string): string | null {
  const hellers = parseMoney(input.replace(/\s/g, "").replace(",", "."));
  if (hellers === null || hellers < 0n) return null;
  const digits = hellers.toString().padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function lineTotal(unitPrice: string, quantity: number): string {
  const price = parseMoney(unitPrice);
  return price === null ? "" : formatMoney(price * BigInt(quantity));
}

export function formatInteger(value: number): string {
  return `${value < 0 ? "-" : ""}${group(String(Math.abs(Math.round(value))))}`;
}

export function formatWeight(grams: number): string {
  return `${formatInteger(grams)}${NBSP}g`;
}

/** At most one decimal: `90 %`, `7,5 %`. */
export function formatPercent(value: number): string {
  return `${String(Math.round(value * 10) / 10).replace(".", ",")}${NBSP}%`;
}

export function formatDuration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const rest = total % 60;
  if (days > 0) return `${days}${NBSP}d ${hours}${NBSP}h`;
  return hours > 0 ? `${hours}${NBSP}h ${rest}${NBSP}min` : `${rest}${NBSP}min`;
}

export function formatAge(from: string, now: number): string {
  return formatDuration(Math.floor((now - Date.parse(from)) / MINUTE_MS));
}

const pragueParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function inPrague(value: string | number): Record<string, string> | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Object.fromEntries(pragueParts.formatToParts(date).map((part) => [part.type, part.value]));
}

/** `10. 12. 2026 14:30` */
export function formatDateTime(value: string): string {
  const parts = inPrague(value);
  if (!parts) return value;
  return `${Number(parts.day)}.${NBSP}${Number(parts.month)}.${NBSP}${parts.year} ${parts.hour}:${parts.minute}`;
}

/** With seconds, for logs where the order of events matters. */
export function formatTimestamp(value: string): string {
  const parts = inPrague(value);
  return parts ? `${formatDateTime(value)}:${parts.second}` : value;
}

export function formatTime(value: number): string {
  const parts = inPrague(value);
  return parts ? `${parts.hour}:${parts.minute}` : "";
}

/** A calendar day `2026-12-10` → `10. 12.` */
export function formatDay(day: string): string {
  const [, month, date] = day.split("-");
  return `${Number(date)}.${NBSP}${Number(month)}.`;
}

/** The Prague calendar day of an instant, as `YYYY-MM-DD`. */
export function pragueDay(value: number): string {
  const parts = inPrague(value);
  return parts ? `${parts.year}-${parts.month}-${parts.day}` : "";
}

/** Calendar arithmetic on `YYYY-MM-DD`, independent of time zones and DST. */
export function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
