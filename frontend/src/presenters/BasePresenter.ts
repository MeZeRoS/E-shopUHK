export type Listener = () => void;

export abstract class BasePresenter<TState> {
  private state: TState;
  private readonly listeners = new Set<Listener>();

  protected constructor(initialState: TState) {
    this.state = initialState;
  }

  public getState = (): TState => this.state;

  public subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  protected setState(patch: Partial<TState> | ((prev: TState) => TState)): void {
    this.state =
      typeof patch === "function"
        ? patch(this.state)
        : { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  public dispose(): void {
    this.listeners.clear();
  }
}
