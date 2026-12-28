import type { Hono } from "hono";
import type { Sql } from "postgres";
import { createApiKeyRepository } from "./api-key-repository";
import { mountApiKeyRoutes } from "./api-key-routes";
import { createApp, requireApiKey, type AppEnv } from "./app";
import type { Config } from "./env";
import { createPaymentLinkRepository } from "./link-repository";
import { mountLinkRoutes } from "./link-routes";
import { mountPublicRoutes } from "./public-routes";
import { createRepository } from "./repository";
import { createSessionRepository } from "./session-repository";
import { mountSessionRoutes } from "./session-routes";
import { mountRoutes } from "./routes";
import { createWebhookRepository } from "./webhook-repository";
import { mountWebhookRoutes } from "./webhook-routes";

/** Wires the adapters into the app. The only place that knows every concrete dependency. */
export function buildApp(config: Config, sql: Sql): Hono<AppEnv> {
  const accounts = createRepository(sql);
  const merchant = requireApiKey({
    apiKeyLimiter: config.apiKeyLimiter,
    findApiKeyByHash: (hash) => accounts.findApiKeyByHash(hash),
  });
  return createApp((app) => {
    mountRoutes(app, { merchant, adminToken: config.adminToken, repository: accounts });
    mountApiKeyRoutes(app, { merchant, keys: createApiKeyRepository(sql) });
    const links = createPaymentLinkRepository(sql);
    mountLinkRoutes(app, { merchant, accounts, links });
    const sessions = createSessionRepository(sql);
    mountSessionRoutes(app, { merchant, accounts, links, sessions });
    mountWebhookRoutes(app, { merchant, webhooks: createWebhookRepository(sql) });
    mountPublicRoutes(app, {
      links,
      sessions,
      receivingAccount: config.receivingAccount,
      openLinkLimiter: config.openLinkLimiter,
      openIpLimiter: config.openIpLimiter,
      linkSessionLimiter: config.linkSessionLimiter,
      checkoutLimiter: config.checkoutLimiter,
    });
  });
}
