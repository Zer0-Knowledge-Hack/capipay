import { parsePaymentAmount, validateSessionTtl } from "@capipay/domain";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, canSeeStore, chooseStore, readJson, type AppEnv } from "./app";
import { sha256Hex } from "./auth";
import { cartBody, priceCart } from "./carts";
import type { CatalogRepository } from "./catalog-repository";
import type { PaymentLinkRepository } from "./link-repository";
import { assertCanReceive, sessionTtlLimits } from "./link-routes";
import type { Repository } from "./repository";
import type { SessionItem, SessionRepository } from "./session-repository";
import { createOnce, eventJson, idempotencyKey, insertSession, sessionJson } from "./sessions";

export interface SessionRouteDeps {
  /** An API key, or anyone of the account for their stores. */
  staff: MiddlewareHandler<AppEnv>;
  accounts: Repository;
  links: PaymentLinkRepository;
  sessions: SessionRepository;
  catalog: CatalogRepository;
  now?: () => Date;
}

export const createSessionBody = z
  .object({
    amount: z.string().optional(),
    items: cartBody.optional(),
    store_id: z.string().nullable().optional(),
    session_ttl_seconds: z
      .number()
      .optional()
      .meta({ ...sessionTtlLimits, description: "How long the buyer has to pay: from 300 to 86400 seconds." }),
  })
  .refine((body) => (body.amount === undefined) !== (body.items === undefined), "Send an amount or items, and not both");

/**
 * A retry that returns the session an earlier request with the same `Idempotency-Key` created is
 * marked `Idempotent-Replayed: true`. The response that created the session never has this header.
 */
const REPLAYED_HEADER = "Idempotent-Replayed";

const notFound = () => new ApiError(404, "not_found", "Checkout session not found");

export function mountSessionRoutes(app: Hono<AppEnv>, deps: SessionRouteDeps): void {
  const { staff, accounts, links, sessions, catalog } = deps;
  const now = deps.now ?? (() => new Date());

  app.post("/v1/checkout_sessions", staff, async (c) => {
    const accountId = c.get("accountId");
    const key = idempotencyKey(c);
    const body = await readJson(c, createSessionBody);
    const typed = body.amount === undefined ? null : parsePaymentAmount(body.amount);
    const ttlSeconds = validateSessionTtl(body.session_ttl_seconds);
    const requested = body.store_id ?? null;
    const createdBy = c.get("member")?.id ?? null;
    // Who asks is part of the request: one person never gets back the sale of another.
    const request = [typed === null ? body.items : typed.toString(), requested, ttlSeconds, ...(createdBy === null ? [] : [createdBy])];
    const fingerprint = await sha256Hex(JSON.stringify(request));

    const idempotency = key === undefined ? null : { key, fingerprint };
    const { session, replayed } = await createOnce({ sessions, now }, accountId, idempotency, async () => {
      let storeId = await chooseStore(c, requested, (id) => links.storeBelongsTo(accountId, id));
      await assertCanReceive(accounts, accountId);
      let sale: { amount: bigint; items: SessionItem[] | null };
      if (typed !== null) sale = { amount: typed, items: null };
      else {
        storeId ??= await catalog.defaultStore(accountId);
        sale = await priceCart(catalog, { accountId, storeId, cart: body.items!, now: now() });
      }
      return insertSession({ sessions, now }, { accountId, storeId, paymentLinkId: null, createdBy, ...sale, ttlSeconds, idempotency });
    });
    if (replayed) c.header(REPLAYED_HEADER, "true");
    return c.json(sessionJson(session), 201);
  });

  app.get("/v1/checkout_sessions/:id", staff, async (c) => {
    const session = await sessions.getSession(c.get("accountId"), c.req.param("id"));
    if (!session || !canSeeStore(c, session.storeId)) throw notFound();
    return c.json(sessionJson(session));
  });

  app.get("/v1/checkout_sessions/:id/events", staff, async (c) => {
    const session = await sessions.getSession(c.get("accountId"), c.req.param("id"));
    if (!session || !canSeeStore(c, session.storeId)) throw notFound();
    return c.json({ data: (await sessions.listEvents(session.id)).map(eventJson) });
  });
}
