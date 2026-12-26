import { PaymentSourceError, type PaymentPage, type PaymentSource } from "@capipay/domain";
import postgres from "postgres";
import { parseEnv, type Bindings } from "./env";
import { createHorizonSource } from "./horizon";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "./networks";
import { createPaymentRepository } from "./payment-repository";
import { processPage, type ProcessResult } from "./payment-processing";

const PAGE_SIZE = 200;
const POLL_MS = 5_000;
const BACKLOG_MS = 250;
const MAX_BACKOFF_MS = 60_000;
/** Consecutive failed ticks before the watcher logs an error worth an alert (about 2 minutes of failures). */
export const FAILURE_ALERT_THRESHOLD = 5;

export interface WatcherState {
  /** Where the source reads from next. Null until the first tick: then the newest block or ledger. */
  cursor: string | null;
  /** Consecutive failed ticks, for the backoff. */
  failures: number;
}

export interface TickResult extends WatcherState {
  delayMs: number;
}

export interface TickDeps {
  source: PaymentSource;
  process(page: PaymentPage): Promise<ProcessResult>;
}

/**
 * Reads one page, processes it, and only then moves the cursor. Any failure keeps the cursor
 * (replaying a page is a no-op) and backs off: 10 s, 20 s, 40 s, then 60 s, or the provider's Retry-After.
 */
export async function runTick(deps: TickDeps, state: WatcherState): Promise<TickResult> {
  try {
    const page = await deps.source.fetchPayments(state.cursor, PAGE_SIZE);
    await deps.process(page);
    // A full page of raw records means more may be waiting, even if most were not payments to us.
    const read = page.rawCount ?? page.payments.length;
    return { cursor: page.nextCursor, failures: 0, delayMs: read >= PAGE_SIZE ? BACKLOG_MS : POLL_MS };
  } catch (error) {
    console.error("watcher tick failed", error);
    const failures = state.failures + 1;
    if (failures >= FAILURE_ALERT_THRESHOLD) {
      console.error(`watcher is failing: ${failures} consecutive ticks failed, payments are not being processed`);
    }
    let delayMs = Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** failures);
    if (error instanceof PaymentSourceError && error.retryAfterSeconds !== null) {
      delayMs = Math.max(delayMs, error.retryAfterSeconds * 1000);
    }
    return { cursor: state.cursor, failures, delayMs };
  }
}

/** The part of the Durable Object state the watcher uses. */
export interface WatcherStorage {
  storage: {
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
  };
}

export interface WatcherOverrides {
  tick?: (state: WatcherState) => Promise<TickResult>;
  now?: () => number;
}

/** One tick against the real adapters: a Postgres client per alarm, like a request, closed afterwards. */
async function liveTick(env: Bindings, state: WatcherState): Promise<TickResult> {
  const config = parseEnv(env);
  const sql = postgres(config.databaseUrl, { max: 1, fetch_types: false, onnotice: () => {} });
  try {
    const source = createHorizonSource({ network: STELLAR_TESTNET, horizonUrl: config.horizonUrl, account: config.receivingAccount });
    const payments = createPaymentRepository(sql);
    return await runTick({ source, process: (page) => processPage({ network: STELLAR_TESTNET, payments, accepted: ACCEPTED_TOKENS }, page) }, state);
  } finally {
    await sql.end();
  }
}

/**
 * The payment watcher: a single Durable Object whose alarm polls Horizon every ~5 s.
 * Its cursor lives in the object's own storage, but every tick writes the network's watermark
 * to Postgres, so the database (Neon) never scales to zero while the watcher runs.
 */
export class PaymentWatcher {
  private readonly tick: (state: WatcherState) => Promise<TickResult>;
  private readonly now: () => number;

  constructor(
    private readonly state: WatcherStorage,
    env: Bindings,
    overrides: WatcherOverrides = {},
  ) {
    this.tick = overrides.tick ?? ((s) => liveTick(env, s));
    this.now = overrides.now ?? Date.now;
  }

  /** `/ensure` (from the cron) starts the alarm loop if it is not running. */
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/ensure") return new Response("not found", { status: 404 });
    if ((await this.state.storage.getAlarm()) === null) await this.state.storage.setAlarm(this.now());
    return Response.json({ ok: true });
  }

  async alarm(): Promise<void> {
    const { storage } = this.state;
    let delayMs = MAX_BACKOFF_MS;
    try {
      const cursor = ((await storage.get("cursor")) as string | undefined) ?? null;
      const failures = ((await storage.get("failures")) as number | undefined) ?? 0;
      const next = await this.tick({ cursor, failures });
      // A tick that succeeded always returns a cursor. Without one, the next tick would restart from the newest
      // ledger and silently skip every payment in between.
      if (next.cursor === null && next.failures === 0) {
        console.error("watcher cursor is missing after a successful tick: payments may be skipped");
      }
      await storage.put("cursor", next.cursor);
      await storage.put("failures", next.failures);
      delayMs = next.delayMs;
    } catch (error) {
      console.error("watcher alarm failed", error);
    }
    await storage.setAlarm(this.now() + delayMs);
  }
}
