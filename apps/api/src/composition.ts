import type { Hono } from "hono";
import type { Sql } from "postgres";
import { createApp, requireApiKey, type AppEnv } from "./app";
import type { Config } from "./env";
import { createPaymentLinkRepository } from "./link-repository";
import { mountLinkRoutes } from "./link-routes";
import { createRepository } from "./repository";
import { mountRoutes } from "./routes";

/** Wires the adapters into the app. The only place that knows every concrete dependency. */
export function buildApp(config: Config, sql: Sql): Hono<AppEnv> {
  const accounts = createRepository(sql);
  const merchant = requireApiKey({
    adminToken: config.adminToken,
    findAccountIdByKeyHash: (hash) => accounts.findAccountIdByKeyHash(hash),
  });
  return createApp((app) => {
    mountRoutes(app, { adminToken: config.adminToken, repository: accounts });
    mountLinkRoutes(app, { merchant, accounts, links: createPaymentLinkRepository(sql) });
  });
}
