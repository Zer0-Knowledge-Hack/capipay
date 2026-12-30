import {
  assertTransition,
  buildPayUri,
  formatUsdc,
  isExpiredAt,
  TESTNET_NETWORK_PASSPHRASE,
} from "@capipay/domain";
import type { Hono } from "hono";
import { ApiError, clientIp, enforce, type AppEnv } from "./app";
import { itemsJson } from "./carts";
import type { CatalogRepository } from "./catalog-repository";
import { mountShopRoutes } from "./catalog-routes";
import type { RateLimiter } from "./env";
import type { PaymentLinkRepository } from "./link-repository";
import { muxedAddress, stellarMemo, TESTNET_USDC } from "./networks";
import type { CheckoutSession, SessionRepository } from "./session-repository";
import { insertSession } from "./sessions";

export interface PublicRouteDeps {
  links: PaymentLinkRepository;
  sessions: SessionRepository;
  /** The shops. Without it there are only payment links. */
  catalog?: CatalogRepository;
  photoLimiter?: RateLimiter;
  receivingAccount: string;
  /** Opening a link: per client IP and link. */
  openLinkLimiter: RateLimiter;
  /** Opening any link: per client IP only, so one client cannot probe many links. Runs before the link lookup. */
  openIpLimiter: RateLimiter;
  /** Sessions created from one link: per link whatever the IP, so a botnet cannot flood one link. */
  linkSessionLimiter: RateLimiter;
  /** The checkout view: per client IP. */
  checkoutLimiter: RateLimiter;
  now?: () => Date;
}

export function mountPublicRoutes(app: Hono<AppEnv>, deps: PublicRouteDeps): void {
  const { links, sessions, receivingAccount } = deps;
  const now = deps.now ?? (() => new Date());

  /** What the buyer sees: status and, while the session can still be paid, how to pay what is due. */
  function publicJson(session: CheckoutSession) {
    const due = session.amount - session.paidTotal;
    const payable =
      (session.status === "pending" || session.status === "partially_paid") && !isExpiredAt(session.expiresAt, now()) && due > 0n;
    return {
      id: session.id,
      status: session.status,
      amount: formatUsdc(session.amount),
      paid_total: formatUsdc(session.paidTotal),
      currency: "USDC",
      items: itemsJson(session.items),
      expires_at: session.expiresAt.toISOString(),
      instructions: payable
        ? {
            network: "testnet",
            destination: receivingAccount,
            // For a payment by hand: the account and the memo in one address. `destination` needs the memo with it.
            muxed_destination: muxedAddress(receivingAccount, stellarMemo(session)),
            amount: formatUsdc(due),
            asset_code: TESTNET_USDC.code,
            asset_issuer: TESTNET_USDC.issuer,
            memo: stellarMemo(session).toString(),
            memo_type: "MEMO_ID",
            sep7_uri: buildPayUri({
              destination: receivingAccount,
              amount: due,
              asset: TESTNET_USDC,
              memo: stellarMemo(session),
              networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
            }),
          }
        : null,
    };
  }

  /** Serving the instructions makes a `created` session `pending`, unless it has already expired. */
  async function markPending(session: CheckoutSession): Promise<CheckoutSession> {
    if (session.status !== "created" || isExpiredAt(session.expiresAt, now())) return session;
    assertTransition("created", "pending");
    return (await sessions.transition(session.id, "created", "pending")) ?? (await sessions.findSession(session.id)) ?? session;
  }

  app.post("/v1/public/payment_links/:id/sessions", async (c) => {
    const linkId = c.req.param("id");
    const ip = clientIp(c);
    // Both IP limits run before the lookup, so scanning link IDs costs no database reads once over the limit.
    await enforce(deps.openIpLimiter, ip);
    await enforce(deps.openLinkLimiter, `${ip}:${linkId}`);
    const link = await links.findPaymentLink(linkId);
    if (!link) throw new ApiError(404, "not_found", "Payment link not found");
    if (!link.active) throw new ApiError(410, "link_inactive", "This payment link is no longer active");
    // After the lookup: only real links get a key, so scanning IDs cannot fill the limiter.
    await enforce(deps.linkSessionLimiter, link.id);
    const session = await insertSession(
      { sessions, now },
      {
        accountId: link.accountId,
        storeId: link.storeId,
        paymentLinkId: link.id,
        createdBy: null,
        amount: link.amount,
        ttlSeconds: link.sessionTtlSeconds,
        idempotency: null,
      },
    );
    return c.json(publicJson(await markPending(session)), 201);
  });

  if (deps.catalog && deps.photoLimiter) {
    mountShopRoutes(app, {
      ...deps,
      catalog: deps.catalog,
      photoLimiter: deps.photoLimiter,
      viewLimiter: deps.checkoutLimiter,
      now,
      open: async (session) => publicJson(await markPending(session)),
    });
  }

  // The view limit is 60 requests a minute per IP: a page can poll once a second, but a shared IP (an office, a
  // mobile carrier) shares that budget, so the checkout page should poll every 3 to 5 seconds and back off on 429.
  app.get("/v1/public/checkout_sessions/:id", async (c) => {
    await enforce(deps.checkoutLimiter, clientIp(c));
    const session = await sessions.findSession(c.req.param("id"));
    if (!session) throw new ApiError(404, "not_found", "Checkout session not found");
    return c.json(publicJson(await markPending(session)));
  });
}
