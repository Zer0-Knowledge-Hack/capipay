import postgres from "postgres";
import { backoffMs, MAX_BACKOFF_MS, POLL_MS } from "./backoff";
import { parseEnv, type Bindings } from "./env";
import { STELLAR_TESTNET } from "./networks";
import { createPayoutRepository } from "./payout-repository";
import { runPayoutStep, type PayoutStep } from "./payouts";
import { createStellarPayouts } from "./stellar-payouts";
import type { WatcherStorage } from "./watcher";

const DELAY_MS: Record<PayoutStep, number> = { idle: 15_000, sent: POLL_MS, waiting: POLL_MS, confirmed: 250, retry: 250 };

export interface SenderOverrides {
  step?: () => Promise<PayoutStep>;
  now?: () => number;
}

/** One step against the real adapters. The only place that reads the payout key. */
async function liveStep(env: Bindings): Promise<PayoutStep> {
  const secret = env.PAYOUT_SECRET;
  if (!secret) throw new Error("PAYOUT_SECRET is missing: payouts are waiting");
  const config = parseEnv(env);
  const channel = createStellarPayouts({ horizonUrl: config.horizonUrl, account: config.receivingAccount, secret });
  const sql = postgres(config.databaseUrl, { max: 1, fetch_types: false, onnotice: () => {} });
  try {
    return await runPayoutStep({ network: STELLAR_TESTNET, payouts: createPayoutRepository(sql), channel });
  } finally {
    await sql.end();
  }
}

/** Sends the payouts of one network: a single Durable Object whose alarm runs one step at a time. */
export class PayoutSender {
  private readonly step: () => Promise<PayoutStep>;
  private readonly now: () => number;

  constructor(
    private readonly state: WatcherStorage,
    env: Bindings,
    overrides: SenderOverrides = {},
  ) {
    this.step = overrides.step ?? (() => liveStep(env));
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
      const failures = ((await storage.get("failures")) as number | undefined) ?? 0;
      try {
        delayMs = DELAY_MS[await this.step()];
        if (failures > 0) await storage.put("failures", 0);
      } catch (error) {
        console.error(`payout step failed (${failures + 1} in a row)`, error);
        delayMs = backoffMs(failures + 1, error);
        await storage.put("failures", failures + 1);
      }
    } finally {
      await storage.setAlarm(this.now() + delayMs);
    }
  }
}
