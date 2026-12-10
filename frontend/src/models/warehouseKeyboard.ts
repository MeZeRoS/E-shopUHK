import { HidScannerListener, type KeyEventLike } from "./hidScanner";

const FUNCTION_KEYS = ["F2", "F4", "F6", "F8", "F9"] as const;
const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;

export type Shortcut =
  | (typeof FUNCTION_KEYS)[number]
  | (typeof ARROWS)[number]
  | "Enter"
  | "Escape"
  | "Alt+1"
  | "Alt+2"
  | "Alt+3"
  | "Alt+4";

export interface WarehouseInputHandlers {
  onScan: (code: string) => void;
  /** Returns whether the shortcut did something on the current screen. */
  onShortcut: (shortcut: Shortcut) => boolean;
}

export interface WarehouseInputPort {
  /** Starts listening and returns the matching stop function. */
  start(handlers: WarehouseInputHandlers): () => void;
}

export type TargetKind = "text" | "radio" | "control" | "none";

/**
 * Finds the shortcut meant by a key press. Keys that the focused element needs
 * itself (Enter on a button, arrows in a radio group) are left alone.
 */
export function shortcutFor(event: KeyEventLike, target: TargetKind): Shortcut | null {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.altKey) {
    const digit = /^Digit([1-4])$/.exec(event.code)?.[1];
    return digit === undefined ? null : (`Alt+${digit}` as Shortcut);
  }
  const functionKey = FUNCTION_KEYS.find((key) => key === event.key);
  if (functionKey) return functionKey;
  if (event.key === "Escape") return "Escape";
  if (event.key === "Enter") return target === "none" ? "Enter" : null;
  const arrow = ARROWS.find((key) => key === event.key);
  if (arrow === undefined || target === "radio") return null;
  const movesCaret = target === "text" && (arrow === "ArrowLeft" || arrow === "ArrowRight");
  return movesCaret ? null : arrow;
}

/** Routes one key press to the scanner first and to the shortcuts second. */
export function routeKey(
  event: KeyEventLike,
  target: TargetKind,
  scanner: HidScannerListener,
  onShortcut: WarehouseInputHandlers["onShortcut"],
): void {
  if (scanner.handleKey(event)) return;
  const shortcut = shortcutFor(event, target);
  if (shortcut === null) return;
  const isFunctionKey = shortcut.startsWith("F");
  // The browser must never react to our function keys, not even where they do nothing.
  if (isFunctionKey) event.preventDefault();
  if (event.repeat && !shortcut.startsWith("Arrow")) return;
  if (onShortcut(shortcut)) event.preventDefault();
}

export class WarehouseKeyboard implements WarehouseInputPort {
  public start(handlers: WarehouseInputHandlers): () => void {
    const scanner = new HidScannerListener(handlers.onScan, insertIntoField);
    const onKeyDown = (event: KeyboardEvent): void => {
      routeKey(event, targetKind(event.target), scanner, handlers.onShortcut);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      scanner.flush();
    };
  }
}

const NON_TEXT_INPUTS = new Set(["radio", "checkbox", "button", "submit", "reset"]);

function targetKind(target: EventTarget | null): TargetKind {
  if (target instanceof HTMLTextAreaElement) return "text";
  if (target instanceof HTMLInputElement) {
    if (target.type === "radio") return "radio";
    return NON_TEXT_INPUTS.has(target.type) ? "control" : "text";
  }
  return target instanceof Element && target.closest("button, a[href], select, summary") ? "control" : "none";
}

function insertIntoField(target: EventTarget | null, text: string): void {
  if (targetKind(target) !== "text") return;
  const field = target as HTMLInputElement | HTMLTextAreaElement;
  if (field.readOnly || field.disabled) return;
  field.setRangeText(text, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, "end");
  field.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
}
