import { PaymentSourceError } from "@capipay/domain";

export const POLL_MS = 5_000;
export const MAX_BACKOFF_MS = 60_000;

/** The wait after `failures` failed runs in a row: 10 s, 20 s, 40 s, then 60 s, or longer if the provider asked for it. */
export function backoffMs(failures: number, error: unknown): number {
  const delay = Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** failures);
  if (error instanceof PaymentSourceError && error.retryAfterSeconds !== null) return Math.max(delay, error.retryAfterSeconds * 1000);
  return delay;
}

/** The part of the Durable Object state an alarm loop uses. */
export interface AlarmStorage {
  storage: {
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
  };
}
