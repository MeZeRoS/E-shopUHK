import { useEffect, useRef, useSyncExternalStore } from "react";
import type { BasePresenter } from "./BasePresenter";

/** The intersection lets TypeScript infer TState, otherwise this is the contract of CLAUDE.md 13.1. */
export function usePresenter<TPresenter extends BasePresenter<TState>, TState>(
  factory: () => TPresenter & BasePresenter<TState>,
): [TState, TPresenter] {
  const presenterRef = useRef<TPresenter | null>(null);
  const presenter = (presenterRef.current ??= factory());
  const state = useSyncExternalStore(presenter.subscribe, presenter.getState);

  useEffect(() => () => presenter.dispose(), [presenter]);
  return [state, presenter];
}
