/** The parts of a DOM KeyboardEvent that the warehouse input needs. */
export interface KeyEventLike {
  readonly key: string;
  readonly code: string;
  readonly timeStamp: number;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly target: EventTarget | null;
  preventDefault(): void;
  stopPropagation(): void;
}

/** Puts typed text back into the field it was meant for. */
export type InsertText = (target: EventTarget | null, text: string) => void;

export const SCAN_MAX_KEY_INTERVAL_MS = 30;
export const SCAN_MIN_LENGTH = 6;
/** Longer than the cadence limit, so a busy main thread does not split a burst. */
const FLUSH_DELAY_MS = 50;

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "NumLock"]);
/** What the unshifted digit row types on a Czech layout when the scanner sends US key codes. */
const CZECH_DIGIT_ROW = new Set(["+", "ě", "š", "č", "ř", "ž", "ý", "á", "í", "é"]);

/**
 * Tells a barcode scanner from a person by typing speed: keys less than 30 ms
 * apart, ended by Enter. Each character is held back until it is clear who typed
 * it. A scan is reported and never reaches the page; anything else is put into
 * the field it was typed in, about 50 ms later.
 */
export class HidScannerListener {
  private scanned = "";
  private typed = "";
  private target: EventTarget | null = null;
  private lastKeyAt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  public constructor(
    private readonly onScan: (code: string) => void,
    private readonly insertText: InsertText,
  ) {}

  /** Returns true when the key was consumed and must not trigger anything else. */
  public handleKey(event: KeyEventLike): boolean {
    if (MODIFIER_KEYS.has(event.key)) return false;
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.repeat) {
      this.flush();
      return false;
    }
    if (event.timeStamp - this.lastKeyAt >= SCAN_MAX_KEY_INTERVAL_MS) this.flush();

    if (event.key === "Enter" && this.scanned.length >= SCAN_MIN_LENGTH) {
      const code = this.scanned;
      this.reset();
      event.preventDefault();
      event.stopPropagation();
      this.onScan(code);
      return true;
    }
    if (event.key.length !== 1 || event.key === " ") {
      this.flush();
      return false;
    }

    event.preventDefault();
    if (this.typed === "") this.target = event.target;
    this.typed += event.key;
    this.scanned += scannedCharacter(event);
    this.lastKeyAt = event.timeStamp;
    this.restartFlushTimer();
    return true;
  }

  /** Gives held characters back to the field. */
  public flush(): void {
    const { typed, target } = this;
    this.reset();
    if (typed !== "") this.insertText(target, typed);
  }

  private reset(): void {
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.scanned = "";
    this.typed = "";
    this.target = null;
  }

  private restartFlushTimer(): void {
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flush();
    }, FLUSH_DELAY_MS);
  }
}

function scannedCharacter(event: KeyEventLike): string {
  const digit = /^Digit(\d)$/.exec(event.code)?.[1];
  if (digit !== undefined && CZECH_DIGIT_ROW.has(event.key)) return digit;
  if (event.code === "Minus" && event.key === "=") return "-";
  return event.key;
}
