/** Time for a wallet to take the screen after the buyer presses the button. */
export const NOTHING_OPENED_MS = 2500;

const LEFT = ["blur", "visibilitychange", "pagehide"];

export interface WalletTimers {
  set(run: () => void, ms: number): number;
  clear(id: number): void;
}

/**
 * Calls `onNothing` if the buyer is still on the page a moment after pressing the wallet button. The browser never
 * says that no app handles a `web+stellar:` link, so this is a guess, and what the page shows must say so.
 * Returns how to stop.
 */
export function watchWalletOpen(page: EventTarget, timers: WalletTimers, onNothing: () => void): () => void {
  const stop = () => {
    timers.clear(timer);
    for (const event of LEFT) page.removeEventListener(event, stop);
  };
  const timer = timers.set(() => {
    stop();
    onNothing();
  }, NOTHING_OPENED_MS);
  for (const event of LEFT) page.addEventListener(event, stop);
  return stop;
}
