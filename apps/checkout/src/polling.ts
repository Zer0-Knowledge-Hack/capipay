import { ApiFailure } from "./api";
import { viewOf, type PublicSession, type View } from "./session";

const MAX_DELAY_MS = 60_000;
/** An expired session can still receive a late payment. */
const EXPIRED_DELAY_MS = 30_000;

export interface DelayInput {
  view: View;
  /** Failed requests in a row. */
  failures: number;
  /** Whether the last failure was a 429. The API counts requests per minute and per IP. */
  rateLimited: boolean;
  /** From 0 to 1: spreads the buyers behind one IP. */
  random: number;
}

/** Milliseconds until the next request, or null when nothing else can change. */
export function nextDelay({ view, failures, rateLimited, random }: DelayInput): number | null {
  if (view === "paid" || view === "refunded") return null;
  if (failures > 0) return Math.min(MAX_DELAY_MS, (rateLimited ? 15_000 : 5000) * 2 ** (failures - 1));
  return view === "expired" ? EXPIRED_DELAY_MS : 3000 + random * 2000;
}

export interface Timers {
  set(run: () => void, delay: number): number;
  clear(id: number): void;
  now(): number;
  random(): number;
}

export interface WatchOptions {
  load(): Promise<PublicSession>;
  onSession(session: PublicSession): void;
  onFailure(failure: ApiFailure): void;
  timers: Timers;
}

export interface SessionWatcher {
  start(): void;
  /** The buyer came back to the page: ask now instead of waiting, unless the API asked for a pause. */
  wake(): void;
  stop(): void;
}

/** Asks for the session again and again, one request at a time, until it is settled or does not exist. */
export function watchSession({ load, onSession, onFailure, timers }: WatchOptions): SessionWatcher {
  let timer: number | null = null;
  let failures = 0;
  let view: View = "waiting";
  let stopped = false;

  async function ask(): Promise<void> {
    timer = null;
    let rateLimited = false;
    try {
      const session = await load();
      if (stopped) return;
      failures = 0;
      view = viewOf(session, timers.now());
      onSession(session);
    } catch (error) {
      if (stopped) return;
      const failure = error instanceof ApiFailure ? error : new ApiFailure("unavailable");
      onFailure(failure);
      if (failure.reason === "not_found") return;
      failures++;
      rateLimited = failure.reason === "rate_limited";
    }
    const delay = nextDelay({ view, failures, rateLimited, random: timers.random() });
    if (delay !== null) timer = timers.set(() => void ask(), delay);
  }

  return {
    start: () => void ask(),
    wake() {
      if (timer === null || failures > 0) return;
      timers.clear(timer);
      void ask();
    },
    stop() {
      stopped = true;
      if (timer !== null) timers.clear(timer);
      timer = null;
    },
  };
}
