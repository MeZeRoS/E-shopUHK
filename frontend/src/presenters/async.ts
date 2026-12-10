/** Lets a presenter ignore answers to requests that a newer one has replaced. */
export class RequestGate {
  private current = 0;

  /** Starts a request and returns a check that stays true until the next one. */
  public open(): () => boolean {
    const ticket = ++this.current;
    return () => ticket === this.current;
  }

  /** Makes every running request stale. */
  public close(): void {
    this.current += 1;
  }
}

/** Runs a task repeatedly. The pause starts after the task ends, so runs never overlap. */
export class Poller {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;

  public constructor(
    private readonly task: () => Promise<void>,
    private readonly intervalMs: number,
  ) {}

  public start(): void {
    this.stop();
    this.schedule(this.generation);
  }

  public stop(): void {
    this.generation += 1;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(generation: number): void {
    this.timer = setTimeout(() => {
      void this.task().finally(() => {
        if (generation === this.generation) this.schedule(generation);
      });
    }, this.intervalMs);
  }
}
