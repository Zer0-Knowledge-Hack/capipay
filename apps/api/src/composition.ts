import type { Hono, MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import { createApp, requireApiKey, type AppEnv } from "./app";
import type { Config } from "./env";
import { createGoogleIdentity, googleKeys, type GoogleKeys } from "./google";
import { createPaymentLinkRepository } from "./link-repository";
import { mountLinkRoutes } from "./link-routes";
import { createMemberRepository, type Role } from "./member-repository";
import { mountMemberRoutes } from "./member-routes";
import { beforeSignIn as signInGate, hasSessionCookie, requireMember, requireRole } from "./member-session";
import { createPinHasher } from "./pin";
import { mountPublicRoutes } from "./public-routes";
import { createRepository } from "./repository";
import { createSessionRepository } from "./session-repository";
import { mountSessionRoutes } from "./session-routes";
import { mountRoutes } from "./routes";
import { createTeamRepository } from "./team-repository";
import { mountTeamRoutes } from "./team-routes";
import { createWebhookRepository } from "./webhook-repository";
import { mountWebhookRoutes } from "./webhook-routes";

/** Wires the adapters into the app. The only place that knows every concrete dependency. */
export function buildApp(config: Config, sql: Sql, keys: GoogleKeys = googleKeys): Hono<AppEnv> {
  const accounts = createRepository(sql);
  const members = createMemberRepository(sql);
  const beforeSignIn = signInGate(config.signInLimiter);
  const signedIn = requireMember(members, config.memberLimiter);
  const owner = requireRole(signedIn, ["owner"]);
  const apiKey = requireApiKey({
    apiKeyLimiter: config.apiKeyLimiter,
    findAccountIdByKeyHash: (hash) => accounts.findAccountIdByKeyHash(hash),
  });
  // An API key, or a signed-in person with one of the roles. A request with an authorization header is never treated as a person's.
  const allow = (...roles: Role[]): MiddlewareHandler<AppEnv> => {
    const person = requireRole(signedIn, roles);
    return (c, next) => (c.req.header("authorization") === undefined && hasSessionCookie(c) ? person(c, next) : apiKey(c, next));
  };
  const merchant = allow("owner");
  const manager = allow("owner", "manager");
  const staff = allow("owner", "manager", "cashier");
  const clientId = config.googleClientId;
  return createApp((app) => {
    mountMemberRoutes(app, {
      beforeSignIn,
      signedIn,
      members,
      google: clientId === null ? null : { clientId, verify: createGoogleIdentity(clientId, keys) },
    });
    mountTeamRoutes(app, {
      beforeSignIn,
      signedIn,
      owner,
      members,
      team: createTeamRepository(sql),
      hashPin: config.pinSecret === null ? null : createPinHasher(config.pinSecret),
    });
    mountRoutes(app, { merchant, staff, adminToken: config.adminToken, repository: accounts });
    const links = createPaymentLinkRepository(sql);
    mountLinkRoutes(app, { manager, accounts, links });
    const sessions = createSessionRepository(sql);
    mountSessionRoutes(app, { staff, accounts, links, sessions });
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
