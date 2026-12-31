import type { Hono, MiddlewareHandler } from "hono";
import type { Sql } from "postgres";
import { createApiKeyRepository } from "./api-key-repository";
import { mountApiKeyRoutes } from "./api-key-routes";
import { createApp, requireApiKey, type AppEnv } from "./app";
import type { Bindings, Config } from "./env";
import { createGoogleIdentity, googleKeys, type GoogleKeys } from "./google";
import { createCatalogRepository } from "./catalog-repository";
import { mountCatalogRoutes } from "./catalog-routes";
import { createPaymentLinkRepository } from "./link-repository";
import { mountLinkRoutes } from "./link-routes";
import { createMemberRepository, type Role } from "./member-repository";
import { mountMemberRoutes } from "./member-routes";
import { beforeSignIn as signInGate, hasSessionCookie, requireMember, requireRole } from "./member-session";
import { mountOpenApiRoute } from "./openapi-routes";
import { createPayoutListRepository } from "./payout-list-repository";
import { mountPayoutRoutes } from "./payout-routes";
import { createPinHasher } from "./pin";
import { mountPublicRoutes } from "./public-routes";
import { createRepository } from "./repository";
import { createSessionRepository } from "./session-repository";
import { mountSessionRoutes } from "./session-routes";
import { createReportRepository } from "./report-repository";
import { mountReportRoutes } from "./report-routes";
import { mountRoutes } from "./routes";
import { mountWatcherRoutes } from "./watcher-routes";
import { createTeamRepository } from "./team-repository";
import { mountTeamRoutes } from "./team-routes";
import { createWebhookDeliveryRepository } from "./webhook-delivery-repository";
import { createWebhookQueue } from "./webhook-queue";
import { createWebhookRepository } from "./webhook-repository";
import { mountWebhookRoutes } from "./webhook-routes";
import { createWebhookSender } from "./webhook-sender";

/** What the dispatcher needs to queue due webhooks. */
export function dispatcherDeps(env: Bindings, sql: Sql) {
  if (!env.WEBHOOK_QUEUE) throw new Error("The WEBHOOK_QUEUE binding is required to send webhooks");
  return { deliveries: createWebhookDeliveryRepository(sql), queue: createWebhookQueue(env.WEBHOOK_QUEUE) };
}

/** What the queue consumer needs to send them. */
export function consumerDeps(sql: Sql) {
  return { deliveries: createWebhookDeliveryRepository(sql), sender: createWebhookSender() };
}

/** Wires the adapters into the app. The only place that knows every concrete dependency. */
export function buildApp(config: Config, sql: Sql, keys: GoogleKeys = googleKeys): Hono<AppEnv> {
  const accounts = createRepository(sql);
  const members = createMemberRepository(sql);
  const beforeSignIn = signInGate(config.signInLimiter);
  const signedIn = requireMember(members, config.memberLimiter);
  const owner = requireRole(signedIn, ["owner"]);
  const apiKey = requireApiKey({
    apiKeyLimiter: config.apiKeyLimiter,
    findApiKeyByHash: (hash) => accounts.findApiKeyByHash(hash),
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
    mountOpenApiRoute(app);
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
    mountApiKeyRoutes(app, { merchant, keys: createApiKeyRepository(sql) });
    mountWatcherRoutes(app, { adminToken: config.adminToken, watcher: config.paymentWatcher });
    const links = createPaymentLinkRepository(sql);
    mountLinkRoutes(app, { manager, accounts, links });
    mountPayoutRoutes(app, { merchant, payouts: createPayoutListRepository(sql) });
    const sessions = createSessionRepository(sql);
    const catalog = createCatalogRepository(sql);
    mountCatalogRoutes(app, { merchant, manager, staff, catalog });
    mountSessionRoutes(app, { staff, accounts, links, sessions, catalog });
    mountWebhookRoutes(app, { merchant, webhooks: createWebhookRepository(sql) });
    mountReportRoutes(app, { merchant, manager, staff, reports: createReportRepository(sql) });
    mountPublicRoutes(app, {
      links,
      sessions,
      catalog,
      photoLimiter: config.photoLimiter,
      receivingAccount: config.receivingAccount,
      openLinkLimiter: config.openLinkLimiter,
      openIpLimiter: config.openIpLimiter,
      linkSessionLimiter: config.linkSessionLimiter,
      checkoutLimiter: config.checkoutLimiter,
    });
  });
}
