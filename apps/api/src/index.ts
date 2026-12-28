import type { ExecutionContext } from "hono";
import postgres from "postgres";
import { ANSWER_HEADERS } from "./app";
import { buildApp } from "./composition";
import { parseEnv, type AlarmNamespace, type Bindings } from "./env";

export { PayoutSender } from "./payout-sender";
export { PaymentWatcher } from "./watcher";

const internalError = () =>
  Response.json({ error: { code: "internal_error", message: "Something went wrong" } }, { status: 500, headers: ANSWER_HEADERS });

/** Starts the alarm loop of a Durable Object if it is not running. */
async function ensureLoop(namespace: AlarmNamespace | undefined, binding: string, name: "watcher" | "sender"): Promise<void> {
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
   * Every minute: make sure the alarm loops of the watcher and the payout sender are running. Each one is
   * started on its own, so a watcher that is down never keeps recorded payouts from being sent.
   */
  async scheduled(_controller: unknown, env: Bindings): Promise<void> {
    const loops = [ensureLoop(env.PAYMENT_WATCHER, "PAYMENT_WATCHER", "watcher")];
    // Without the key there is nothing to send: payments are still detected and payouts wait.
    if (env.PAYOUT_SECRET) loops.push(ensureLoop(env.PAYOUT_SENDER, "PAYOUT_SENDER", "sender"));
    const errors = (await Promise.allSettled(loops)).flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
    if (errors.length > 0) throw new AggregateError(errors, errors.map((e) => (e instanceof Error ? e.message : String(e))).join("; "));
  },
};
