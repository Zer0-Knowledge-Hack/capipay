import type { ExecutionContext } from "hono";
import postgres from "postgres";
import { buildApp } from "./composition";
import { parseEnv, type Bindings } from "./env";

export { PaymentWatcher } from "./watcher";

const internalError = () =>
  Response.json({ error: { code: "internal_error", message: "Something went wrong" } }, { status: 500 });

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
  /** Every minute: make sure the single watcher's alarm loop is running. */
  async scheduled(_controller: unknown, env: Bindings): Promise<void> {
    if (!env.PAYMENT_WATCHER) throw new Error("The PAYMENT_WATCHER Durable Object binding is required");
    const watcher = env.PAYMENT_WATCHER.get(env.PAYMENT_WATCHER.idFromName("testnet"));
    const res = await watcher.fetch("https://watcher/ensure");
    if (!res.ok) throw new Error(`The payment watcher answered ${res.status}`);
  },
};
