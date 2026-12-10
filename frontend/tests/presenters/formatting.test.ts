import { describe, expect, it } from "vitest";
import { translate, translateCode } from "../../src/i18n";
import { cs } from "../../src/i18n/cs";
import { en } from "../../src/i18n/en";
import {
  addDays,
  formatDateTime,
  formatDuration,
  formatMoney,
  formatPercent,
  formatTimestamp,
  lineTotal,
  parseMoney,
  parseMoneyInput,
  pragueDay,
} from "../../src/presenters/formatting";

const plain = (text: string) => text.replaceAll(" ", " ");

describe("formatting", () => {
  it("NFR-11: writes money as 1 234,50 Kč", () => {
    expect(formatMoney("1234.50")).toBe("1 234,50 Kč");
    expect(plain(formatMoney("1234567.8"))).toBe("1 234 567,80 Kč");
    expect(plain(formatMoney("0.05"))).toBe("0,05 Kč");
    expect(plain(formatMoney("999"))).toBe("999,00 Kč");
    expect(plain(formatMoney("-12.30"))).toBe("-12,30 Kč");
    expect(formatMoney("n/a")).toBe("n/a");
  });

  it("calculates with money exactly, where floating point does not", () => {
    expect(1.1 * 3).not.toBe(3.3);
    expect(plain(lineTotal("1.10", 3))).toBe("3,30 Kč");
    expect(plain(lineTotal("99999999.99", 999))).toBe("99 899 999 990,01 Kč");
    expect(parseMoney("12.345")).toBeNull();
  });

  it("reads amounts the way people type them", () => {
    expect(parseMoneyInput("2 500,5")).toBe("2500.50");
    expect(parseMoneyInput("2 500")).toBe("2500.00");
    expect(parseMoneyInput("0,05")).toBe("0.05");
    expect(parseMoneyInput("-1")).toBeNull();
    expect(parseMoneyInput("abc")).toBeNull();
  });

  it("NFR-11: shows UTC timestamps in Europe/Prague, in winter and in summer", () => {
    expect(plain(formatDateTime("2026-12-10T13:30:00Z"))).toBe("10. 12. 2026 14:30");
    expect(plain(formatDateTime("2026-07-01T22:30:00Z"))).toBe("2. 7. 2026 00:30");
    expect(plain(formatTimestamp("2026-12-10T13:30:07.5Z"))).toBe("10. 12. 2026 14:30:07");
  });

  it("knows the Prague day and moves over DST changes by whole days", () => {
    expect(pragueDay(Date.parse("2026-12-10T23:30:00Z"))).toBe("2026-12-11");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
  });

  it("writes percentages and durations", () => {
    expect(plain(formatPercent(90))).toBe("90 %");
    expect(plain(formatPercent(7.46))).toBe("7,5 %");
    expect(plain(formatDuration(87))).toBe("1 h 27 min");
    expect(plain(formatDuration(45))).toBe("45 min");
    expect(plain(formatDuration(1500))).toBe("1 d 1 h");
  });
});

describe("translations", () => {
  it("NFR-11: both languages have the same placeholders in every message", () => {
    const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
    expect(Object.keys(en).sort()).toEqual(Object.keys(cs).sort());
    for (const [key, text] of Object.entries(cs)) {
      expect(placeholders(en[key as keyof typeof cs]), key).toEqual(placeholders(text));
      expect(text.trim(), key).not.toBe("");
    }
  });

  it("translates codes and shows unknown ones as they are", () => {
    expect(translateCode("cs", "orderStatus", "VYJIMKA")).toBe("Výjimka");
    expect(translateCode("en", "orderStatus", "VYJIMKA")).toBe("Exception");
    expect(translateCode("cs", "auditAction", "SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(translateCode("cs", "orderStatus", "toString")).toBe("toString");
  });

  it("fills parameters in", () => {
    expect(translate("cs", "common.page", { page: 2, count: 5 })).toBe("Strana 2 z 5");
  });
});
