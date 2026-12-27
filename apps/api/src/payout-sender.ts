import postgres from "postgres";
import { backoffMs, MAX_BACKOFF_MS, POLL_MS, type AlarmStorage } from "./alarm-loop";
import { parseEnv, type Bindings } from "./env";
import { STELLAR_TESTNET } from "./networks";
import { createPayoutRepository } from "./payout-repository";
import { runPayoutStep, type PayoutStep } from "./payouts";
import { createStellarPayouts } from "./stellar-payouts";

/** With nothing to send. It is the longest a new payout waits before it is signed. */
const IDLE_MS = 15_000;
/** The queue moved, so another payout may be ready. */
const NEXT_MS = 250;
const DELAY_MS: Record<PayoutStep, number> = { idle: IDLE_MS, sent: POLL_MS, waiting: POLL_MS, confirmed: NEXT_MS, retry: NEXT_MS };

export interface SenderOverrides {
  step?: () => Promise<PayoutStep>;
  now?: () => number;
}

/** One step against the real adapters. The only place that uses the payout key. */
async function liveStep(env: Bindings): Promise<PayoutStep> {
  const secret = env.PAYOUT_SECRET;
  if (!secret) throw new Error("PAYOUT_SECRET is required to send payouts");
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
    private readonly state: AlarmStorage,
    private readonly env: Bindings,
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
    if (!this.env.PAYOUT_SECRET) {
      // The key was removed. Without a new alarm the loop ends here, and the cron starts it again once the key is back.
      console.error("PAYOUT_SECRET is not set: payouts are waiting");
      return;
    }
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
