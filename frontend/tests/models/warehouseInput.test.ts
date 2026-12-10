import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HidScannerListener, type KeyEventLike } from "../../src/models/hidScanner";
import { routeKey, type Shortcut, shortcutFor, type TargetKind } from "../../src/models/warehouseKeyboard";

class Key implements KeyEventLike {
  public readonly altKey = false;
  public readonly ctrlKey = false;
  public readonly metaKey = false;
  public readonly shiftKey = false;
  public readonly repeat = false;
  public readonly isComposing = false;
  public readonly code: string = "";
  public readonly target: EventTarget | null = null;
  public prevented = false;
  public stopped = false;

  public constructor(
    public readonly key: string,
    public readonly timeStamp: number,
    patch: Partial<KeyEventLike> = {},
  ) {
    Object.assign(this, patch);
  }

  public preventDefault(): void {
    this.prevented = true;
  }

  public stopPropagation(): void {
    this.stopped = true;
  }
}

/** A text field that behaves like the browser: it gets a character unless the default was prevented. */
function setup() {
  const scans: string[] = [];
  const field = { value: "" };
  const scanner = new HidScannerListener(
    (code) => scans.push(code),
    (_, text) => (field.value += text),
  );
  let now = 1000;
  const press = (key: string, gap: number, patch: Partial<KeyEventLike> = {}): Key => {
    now += gap;
    vi.advanceTimersByTime(gap);
    const event = new Key(key, now, patch);
    scanner.handleKey(event);
    if (!event.prevented && key.length === 1) field.value += key;
    return event;
  };
  const type = (text: string, gap: number): Key[] => [...text].map((key) => press(key, gap));
  return { scans, field, press, type };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("HidScannerListener", () => {
  it("NFR-09: reports a burst ended by Enter without any focused input", () => {
    const { scans, type, press } = setup();
    type("8594001000011", 8);
    press("Enter", 8);
    expect(scans).toEqual(["8594001000011"]);
  });

  it("NFR-09: does not leak scanned digits into a focused field or press a focused button", () => {
    const { scans, field, type, press } = setup();
    const digits = type("8594001000011", 29);
    const enter = press("Enter", 29);
    vi.advanceTimersByTime(1000);
    expect(scans).toHaveLength(1);
    expect(field.value).toBe("");
    expect(digits.every((event) => event.prevented)).toBe(true);
    expect(enter).toMatchObject({ prevented: true, stopped: true });
  });

  it("treats keys 30 ms or more apart as typing and gives them back to the field in order", () => {
    const { scans, field, type, press } = setup();
    type("1300123", 30);
    const enter = press("Enter", 30);
    expect(scans).toEqual([]);
    expect(field.value).toBe("1300123");
    expect(enter.prevented).toBe(false);
  });

  it("gives fast typing without Enter back after a moment", () => {
    const { scans, field, type } = setup();
    type("1300", 10);
    expect(field.value).toBe("");
    vi.advanceTimersByTime(60);
    expect(field.value).toBe("1300");
    expect(scans).toEqual([]);
  });

  it("keeps what was typed just before a scan and reports only the scan", () => {
    const { scans, field, type, press } = setup();
    type("12", 200);
    press("8", 200);
    type("594001000011", 5);
    press("Enter", 5);
    expect(field.value).toBe("12");
    expect(scans).toEqual(["8594001000011"]);
  });

  it("returns held characters before Backspace acts on them", () => {
    const { field, press } = setup();
    press("7", 100);
    press("Backspace", 10);
    expect(field.value).toBe("7");
  });

  it("accepts Shift between the characters of a tracking number", () => {
    const { scans, press } = setup();
    for (const key of "PPL88492") {
      press("Shift", 4);
      press(key, 4);
    }
    press("Enter", 4);
    expect(scans).toEqual(["PPL88492"]);
  });

  it("reads US scanner digits and dashes on a Czech keyboard layout", () => {
    const { scans, press } = setup();
    const czech = ["é", "+", "ě", "š", "č", "ř", "ž", "ý", "á", "í"];
    for (const digit of "2026") press(czech[Number(digit)] ?? "", 5, { code: `Digit${digit}` });
    press("=", 5, { code: "Minus" });
    for (const digit of "000123") press(czech[Number(digit)] ?? "", 5, { code: `Digit${digit}` });
    press("Enter", 5);
    expect(scans).toEqual(["2026-000123"]);
  });

  it("does not take a held-down key for a scanner", () => {
    const { scans, field, press } = setup();
    press("1", 100);
    for (let i = 0; i < 9; i += 1) press("1", 25, { repeat: true });
    press("Enter", 25);
    expect(scans).toEqual([]);
    expect(field.value).toBe("1111111111");
  });
});

describe("warehouse shortcuts", () => {
  function send(event: Key, target: TargetKind, handled = true): Shortcut[] {
    const received: Shortcut[] = [];
    const scanner = new HidScannerListener(
      () => undefined,
      () => undefined,
    );
    routeKey(event, target, scanner, (shortcut) => {
      received.push(shortcut);
      return handled;
    });
    return received;
  }

  it("NFR-09: blocks the browser's own action of F2, F4, F6, F8 and F9 even where they do nothing", () => {
    for (const name of ["F2", "F4", "F6", "F8", "F9"]) {
      const event = new Key(name, 1);
      expect(send(event, "text", false)).toEqual([name]);
      expect(event.prevented).toBe(true);
    }
  });

  it("leaves Alt+F4 and Ctrl shortcuts to the system", () => {
    for (const patch of [{ altKey: true }, { ctrlKey: true }]) {
      const event = new Key("F4", 1, { code: "F4", ...patch });
      expect(send(event, "none")).toEqual([]);
      expect(event.prevented).toBe(false);
    }
  });

  it("recognizes Alt+1 to Alt+4 by key position, so the Czech layout works too", () => {
    expect(shortcutFor(new Key("ě", 1, { altKey: true, code: "Digit2" }), "text")).toBe("Alt+2");
    expect(shortcutFor(new Key("ř", 1, { altKey: true, code: "Digit5" }), "text")).toBeNull();
  });

  it("leaves Enter to a focused control and arrows to a radio group or the caret", () => {
    expect(shortcutFor(new Key("Enter", 1), "none")).toBe("Enter");
    expect(shortcutFor(new Key("Enter", 1), "control")).toBeNull();
    expect(shortcutFor(new Key("Enter", 1), "text")).toBeNull();
    expect(shortcutFor(new Key("ArrowDown", 1), "radio")).toBeNull();
    expect(shortcutFor(new Key("ArrowLeft", 1), "text")).toBeNull();
    expect(shortcutFor(new Key("ArrowDown", 1), "text")).toBe("ArrowDown");
  });

  it("runs a held function key only once", () => {
    const event = new Key("F2", 1, { repeat: true });
    expect(send(event, "none")).toEqual([]);
    expect(event.prevented).toBe(true);
  });
});
