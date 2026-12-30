import type { PaymentPage, PaymentSource } from "@capipay/domain";
import postgres from "postgres";
import { backoffMs, MAX_BACKOFF_MS, POLL_MS, type AlarmStorage } from "./alarm-loop";
import { parseEnv, type Bindings } from "./env";
import { createHorizonSource } from "./horizon";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "./networks";
import { createPaymentRepository } from "./payment-repository";
import { processPage } from "./payment-processing";

const PAGE_SIZE = 200;
const BACKLOG_MS = 250;
/** How often the database hears from the watcher while no payment arrives. Hyperdrive allows 100,000 queries a day for free. */
export const SWEEP_MS = 30_000;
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
  process(page: PaymentPage): Promise<unknown>;
  /** How far the database says the network was read. Asked only when there is no cursor. */
  watermark(): Promise<Date | null>;
}

/**
 * Reads one page, processes it, and only then moves the cursor. Any failure keeps the cursor
 * (replaying a page is a no-op) and backs off: 10 s, 20 s, 40 s, then 60 s, or the provider's Retry-After.
 */
export async function runTick(deps: TickDeps, state: WatcherState): Promise<TickResult> {
  try {
    const since = state.cursor === null ? await deps.watermark() : null;
    const page = await deps.source.fetchPayments(state.cursor, PAGE_SIZE, since);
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
    return { cursor: state.cursor, failures, delayMs: backoffMs(failures, error) };
  }
}

/**
 * Passes on every page with payments right away, and an empty one only every `SWEEP_MS`: it has nothing to record,
 * so it only moves the watermark and expires sessions. A payment is late by its network time, never by when the
 * sweep runs. The time is kept in memory: after a restart, the first page is passed on.
 */
export function createPageGate(now: () => number) {
  let passedAt: number | null = null;
  return async (page: PaymentPage, process: TickDeps["process"]): Promise<void> => {
    if (page.payments.length === 0 && passedAt !== null && now() - passedAt < SWEEP_MS) return;
    await process(page);
    passedAt = now();
  };
}

export interface WatcherOverrides {
  tick?: (state: WatcherState) => Promise<TickResult>;
  now?: () => number;
}

/** One tick against the real adapters: a Postgres client per alarm, like a request, closed afterwards. */
async function liveTick(env: Bindings, state: WatcherState, gate: ReturnType<typeof createPageGate>): Promise<TickResult> {
  const config = parseEnv(env);
  const sql = postgres(config.databaseUrl, { max: 1, fetch_types: false, onnotice: () => {} });
  try {
    const source = createHorizonSource({ network: STELLAR_TESTNET, horizonUrl: config.horizonUrl, account: config.receivingAccount });
    const payments = createPaymentRepository(sql);
    const record = (page: PaymentPage) => processPage({ network: STELLAR_TESTNET, payments, accepted: ACCEPTED_TOKENS }, page);
    const watermark = () => payments.readWatermark(STELLAR_TESTNET);
    return await runTick({ source, process: (page) => gate(page, record), watermark }, state);
  } finally {
    await sql.end();
  }
}

/**
 * The payment watcher: a single Durable Object whose alarm polls Horizon every ~5 s.
 * Its cursor lives in the object's own storage, but it writes the network's watermark to Postgres
 * about every `SWEEP_MS`, so the database (Neon) never scales to zero while the watcher runs.
 */
export class PaymentWatcher {
  private readonly tick: (state: WatcherState) => Promise<TickResult>;
  private readonly now: () => number;

  constructor(
    private readonly state: AlarmStorage,
    env: Bindings,
    overrides: WatcherOverrides = {},
  ) {
    this.now = overrides.now ?? Date.now;
    const gate = createPageGate(this.now);
    this.tick = overrides.tick ?? ((s) => liveTick(env, s, gate));
  }

  /** `/ensure` (from the cron) starts the alarm loop if it is not running. `/cursor` (from the admin) moves it back. */
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/cursor") return this.moveCursor(((await request.json()) as { cursor: string }).cursor);
    if (pathname !== "/ensure") return new Response("not found", { status: 404 });
    if ((await this.state.storage.getAlarm()) === null) await this.state.storage.setAlarm(this.now());
    return Response.json({ ok: true });
  }

  /**
   * Only back: reading again records nothing twice, while moving forward would skip payments. With no cursor there
   * is nothing to compare with, so only `0`, the whole history, is sure to skip nothing.
   */
  private async moveCursor(cursor: string): Promise<Response> {
    const { storage } = this.state;
    const previous = ((await storage.get("cursor")) as string | undefined) ?? null;
    if (BigInt(cursor) > BigInt(previous ?? 0)) {
      const message = previous === null ? "there is no cursor, so only 0 is accepted" : `it is at ${previous}`;
      const error = { code: "cursor_ahead", message: `The cursor can only move back, and ${message}` };
      return Response.json({ error }, { status: 409 });
    }
    await storage.put("cursor", cursor);
    console.warn(`watcher cursor moved by an admin from ${previous} to ${cursor}`);
    return Response.json({ previous, cursor });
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
      // The cursor may have been moved while the tick was running: then the move wins.
      if ((((await storage.get("cursor")) as string | undefined) ?? null) === cursor) await storage.put("cursor", next.cursor);
      await storage.put("failures", next.failures);
      delayMs = next.delayMs;
    } catch (error) {
      console.error("watcher alarm failed", error);
    }
    await storage.setAlarm(this.now() + delayMs);
  }
}
