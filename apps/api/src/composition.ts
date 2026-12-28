import type { Hono, MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import { createApp, requireApiKey, type AppEnv } from "./app";
import type { Config } from "./env";
import { createGoogleIdentity, googleKeys, type GoogleKeys } from "./google";
import { createPaymentLinkRepository } from "./link-repository";
import { mountLinkRoutes } from "./link-routes";
import { createMemberRepository } from "./member-repository";
import { hasSessionCookie, mountMemberRoutes, requireMember } from "./member-routes";
import { mountPublicRoutes } from "./public-routes";
import { createRepository } from "./repository";
import { createSessionRepository } from "./session-repository";
import { mountSessionRoutes } from "./session-routes";
import { mountRoutes } from "./routes";
import { createWebhookRepository } from "./webhook-repository";
import { mountWebhookRoutes } from "./webhook-routes";

/** Wires the adapters into the app. The only place that knows every concrete dependency. */
export function buildApp(config: Config, sql: Sql, keys: GoogleKeys = googleKeys): Hono<AppEnv> {
  const accounts = createRepository(sql);
  const members = createMemberRepository(sql);
  const signedIn = requireMember(members, config.memberLimiter);
  const apiKey = requireApiKey({
    apiKeyLimiter: config.apiKeyLimiter,
    findAccountIdByKeyHash: (hash) => accounts.findAccountIdByKeyHash(hash),
  });
  // An API key, or a signed-in member. A request with an authorization header is never treated as a member's.
  const merchant: MiddlewareHandler<AppEnv> = (c, next) =>
    c.req.header("authorization") === undefined && hasSessionCookie(c) ? signedIn(c, next) : apiKey(c, next);
  const clientId = config.googleClientId;
  return createApp((app) => {
    mountMemberRoutes(app, {
      signedIn,
      members,
      google: clientId === null ? null : { clientId, verify: createGoogleIdentity(clientId, keys) },
      signInLimiter: config.signInLimiter,
    });
    mountRoutes(app, { merchant, adminToken: config.adminToken, repository: accounts });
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
