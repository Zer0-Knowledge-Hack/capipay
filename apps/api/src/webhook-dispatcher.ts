import postgres from "postgres";
import { backoffMs, MAX_BACKOFF_MS, POLL_MS, type AlarmStorage } from "./alarm-loop";
import { dispatcherDeps } from "./composition";
import { parseEnv, type Bindings } from "./env";
import { DISPATCH_LIMIT, dispatchWebhooks } from "./webhook-delivery";

/** A full batch was queued, so more may be due. */
const NEXT_MS = 250;
/** Nothing was due. Each run is a database query, and Hyperdrive allows 100,000 a day for free. */
const IDLE_MS = 15_000;

export interface DispatcherOverrides {
  /** Returns how many deliveries it queued. */
  tick?: () => Promise<number>;
  now?: () => number;
}

async function liveTick(env: Bindings): Promise<number> {
  const config = parseEnv(env);
  const sql = postgres(config.databaseUrl, { max: 1, fetch_types: false, onnotice: () => {} });
  try {
    return await dispatchWebhooks(dispatcherDeps(env, sql));
  } finally {
    await sql.end();
  }
}

/** Puts due webhook deliveries on the queue: a single Durable Object whose alarm runs every ~5 s, or ~15 s while nothing is due. */
export class WebhookDispatcher {
  private readonly tick: () => Promise<number>;
  private readonly now: () => number;

  constructor(
    private readonly state: AlarmStorage,
    env: Bindings,
    overrides: DispatcherOverrides = {},
  ) {
    this.tick = overrides.tick ?? (() => liveTick(env));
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
        const queued = await this.tick();
        delayMs = queued >= DISPATCH_LIMIT ? NEXT_MS : queued > 0 ? POLL_MS : IDLE_MS;
        if (failures > 0) await storage.put("failures", 0);
      } catch (error) {
        console.error(`webhook dispatch failed (${failures + 1} in a row)`, error);
        delayMs = backoffMs(failures + 1, error);
        await storage.put("failures", failures + 1);
      }
    } finally {
      await storage.setAlarm(this.now() + delayMs);
    }
  }
}
