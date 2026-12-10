import type { Message, MessageKey } from "../../i18n";
import type { AudioFeedbackPort } from "../../models/audioFeedback";
import type { Shortcut, WarehouseInputHandlers } from "../../models/warehouseKeyboard";
import { BasePresenter } from "../BasePresenter";
import { toErrorMessage } from "../errors";

export interface TerminalState {
  /** A command is running, so the buttons wait. */
  busy: boolean;
  banner: { kind: "success" | "error" | "info"; message: Message } | null;
  /** Changes its id with every scan, which restarts the flash. */
  feedback: { id: number; kind: "success" | "error" } | null;
  lastCode: string | null;
  manualCode: string;
  /** Goes up whenever the manual input should take the focus. */
  manualFocusRequest: number;
}

export const INITIAL_TERMINAL: TerminalState = {
  busy: false,
  banner: null,
  feedback: null,
  lastCode: null,
  manualCode: "",
  manualFocusRequest: 0,
};

type Task = (isCurrent: () => boolean) => Promise<void>;

/**
 * What the four warehouse screens share: scanned and typed codes, shortcuts,
 * sound and flash feedback, and a queue that runs requests one after another, so
 * quick scans are counted in order.
 */
export abstract class TerminalPresenter<TState extends TerminalState>
  extends BasePresenter<TState>
  implements WarehouseInputHandlers
{
  private run = 0;
  private queue: Promise<void> = Promise.resolve();

  protected constructor(
    initialState: TState,
    private readonly audio: AudioFeedbackPort,
  ) {
    super(initialState);
  }

  public stop(): void {
    this.run += 1;
    this.patch({ busy: false });
  }

  public onScan = (code: string): void => {
    void this.submitCode(code);
  };

  public onShortcut = (shortcut: Shortcut): boolean => {
    if (shortcut === "F6") {
      this.patch({ manualFocusRequest: this.getState().manualFocusRequest + 1 });
      return true;
    }
    if (this.handleShortcut(shortcut)) return true;
    if (shortcut !== "Escape") return false;
    this.patch({ banner: null, manualCode: "" });
    return true;
  };

  public setManualCode(manualCode: string): void {
    this.patch({ manualCode });
  }

  /** Enter in the empty field does the same as Enter anywhere else on the screen. */
  public async submitManualCode(): Promise<void> {
    const code = this.getState().manualCode.trim();
    this.patch({ manualCode: "" });
    if (code === "") await this.primaryAction();
    else await this.submitCode(code);
  }

  public async submitCode(code: string): Promise<void> {
    this.patch({ lastCode: code });
    if (this.isDialogOpen()) this.signalError({ key: "terminal.dialogOpen" });
    else await this.handleCode(code);
  }

  public abstract primaryAction(): Promise<void>;
  protected abstract handleCode(code: string): Promise<void>;
  protected abstract handleShortcut(shortcut: Shortcut): boolean;
  protected abstract isDialogOpen(): boolean;

  protected patch(patch: Partial<TerminalState>): void {
    this.setState((previous) => ({ ...previous, ...patch }));
  }

  /** Call first in `start`: answers to requests from before are ignored from now on. */
  protected beginRun(): void {
    this.run += 1;
    this.queue = Promise.resolve();
  }

  protected enqueue(task: Task, errors: Partial<Record<string, MessageKey>> = {}): Promise<void> {
    const run = this.run;
    const isCurrent = (): boolean => run === this.run;
    this.queue = this.queue.then(async () => {
      if (!isCurrent()) return;
      try {
        await task(isCurrent);
      } catch (error) {
        if (isCurrent()) this.signalError(toErrorMessage(error, errors));
      }
    });
    return this.queue;
  }

  /** Like `enqueue`, but a second press while it runs does nothing. */
  protected async command(task: Task, errors: Partial<Record<string, MessageKey>> = {}): Promise<void> {
    if (this.getState().busy) return;
    this.patch({ busy: true });
    await this.enqueue(async (isCurrent) => {
      try {
        await task(isCurrent);
      } finally {
        if (isCurrent()) this.patch({ busy: false });
      }
    }, errors);
  }

  protected signalSuccess(message: Message | null = null): void {
    this.audio.success();
    this.patch({ feedback: this.nextFeedback("success"), banner: message && { kind: "success", message } });
  }

  protected signalError(message: Message): void {
    this.audio.error();
    this.patch({ feedback: this.nextFeedback("error"), banner: { kind: "error", message } });
  }

  protected inform(message: Message): void {
    this.patch({ banner: { kind: "info", message } });
  }

  private nextFeedback(kind: "success" | "error"): TerminalState["feedback"] {
    return { id: (this.getState().feedback?.id ?? 0) + 1, kind };
  }
}

/** Moves a selection by one and stops at both ends. Without a selection it starts at the first entry. */
export function step<T>(items: readonly T[], current: T | null, delta: 1 | -1): T | null {
  const index = current === null ? -1 : items.indexOf(current);
  if (index === -1) return items[0] ?? null;
  return items[Math.min(items.length - 1, Math.max(0, index + delta))] ?? null;
}
