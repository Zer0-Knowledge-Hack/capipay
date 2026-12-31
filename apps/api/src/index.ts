import type { ExecutionContext } from "hono";
import postgres from "postgres";
import { ANSWER_HEADERS } from "./app";
import { buildApp, consumerDeps } from "./composition";
import { parseEnv, type AlarmNamespace, type Bindings } from "./env";
import { deliverWebhook } from "./webhook-delivery";
import { consumeWebhookBatch, type QueueBatch } from "./webhook-queue";

export { PayoutSender } from "./payout-sender";
export { PaymentWatcher } from "./watcher";
export { WebhookDispatcher } from "./webhook-dispatcher";

const internalError = () =>
  Response.json({ error: { code: "internal_error", message: "Something went wrong" } }, { status: 500, headers: ANSWER_HEADERS });

/** Starts the alarm loop of a Durable Object if it is not running. */
async function ensureLoop(namespace: AlarmNamespace | undefined, binding: string, name: "watcher" | "sender" | "dispatcher"): Promise<void> {
  if (!namespace) throw new Error(`The ${binding} Durable Object binding is required`);
  const res = await namespace.get(namespace.idFromName("testnet")).fetch(`https://${name}/ensure`);
  if (!res.ok) throw new Error(`The ${binding} loop answered ${res.status}`);
}

export default {
  async fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
    let config;
    try {
      config = parseEnv(env);
    } catch (error) {
      console.error(error);
      return internalError();
    }
    // In Workers a connection belongs to the request that opened it, so each request gets
    // its own client (Hyperdrive pools the real connections) and closes it once answered.
    const sql = postgres(config.databaseUrl, { max: 1, fetch_types: false, onnotice: () => {} });
    try {
      return await buildApp(config, sql).fetch(request, env, ctx);
    } finally {
      ctx.waitUntil(sql.end());
    }
  },
  /**
   * Every minute: make sure the alarm loops of the watcher, the payout sender and the webhook dispatcher are
   * running. Each one is started on its own, so a watcher that is down never keeps the others from working.
   */
  async scheduled(_controller: unknown, env: Bindings): Promise<void> {
    const loops = [ensureLoop(env.PAYMENT_WATCHER, "PAYMENT_WATCHER", "watcher")];
    // Without the key there is nothing to send: payments are still detected and payouts wait.
    if (env.PAYOUT_SECRET) loops.push(ensureLoop(env.PAYOUT_SENDER, "PAYOUT_SENDER", "sender"));
    if (env.WEBHOOK_QUEUE) loops.push(ensureLoop(env.WEBHOOK_DISPATCHER, "WEBHOOK_DISPATCHER", "dispatcher"));
    const errors = (await Promise.allSettled(loops)).flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
    if (errors.length > 0) throw new AggregateError(errors, errors.map((e) => (e instanceof Error ? e.message : String(e))).join("; "));
  },
  /** The consumer of the webhook queue. Each message is the ID of one delivery. */
  async queue(batch: QueueBatch, env: Bindings): Promise<void> {
    const config = parseEnv(env);
    const sql = postgres(config.databaseUrl, { max: 1, fetch_types: false, onnotice: () => {} });
    try {
      const deps = consumerDeps(sql);
      await consumeWebhookBatch(batch, (id) => deliverWebhook(deps, id));
    } finally {
      await sql.end();
    }
  },
};
