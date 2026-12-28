import { parsePaymentAmount, validateSessionTtl } from "@capipay/domain";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, canSeeStore, chooseStore, readJson, type AppEnv } from "./app";
import { sha256Hex } from "./auth";
import { cartBody, priceCart } from "./carts";
import type { CatalogRepository } from "./catalog-repository";
import type { PaymentLinkRepository } from "./link-repository";
import { assertCanReceive } from "./link-routes";
import type { Repository } from "./repository";
import { SessionConflict, type CheckoutSession, type SessionItem, type SessionRepository } from "./session-repository";
import { eventJson, insertSession, sessionJson } from "./sessions";

const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

export interface SessionRouteDeps {
  /** An API key, or anyone of the account for their stores. */
  staff: MiddlewareHandler<AppEnv>;
  accounts: Repository;
  links: PaymentLinkRepository;
  sessions: SessionRepository;
  catalog: CatalogRepository;
  now?: () => Date;
}

const createBody = z
  .object({
    amount: z.string().optional(),
    items: cartBody.optional(),
    store_id: z.string().nullable().optional(),
    session_ttl_seconds: z.number().optional(),
  })
  .refine((body) => (body.amount === undefined) !== (body.items === undefined), "Send an amount or items, and not both");

/**
 * A retry that returns the session an earlier request with the same `Idempotency-Key` created is
 * marked `Idempotent-Replayed: true`. The response that created the session never has this header.
 */
const REPLAYED_HEADER = "Idempotent-Replayed";

function replayed(c: Context, session: CheckoutSession) {
  c.header(REPLAYED_HEADER, "true");
  return c.json(sessionJson(session), 201);
}

const notFound = () => new ApiError(404, "not_found", "Checkout session not found");

export function mountSessionRoutes(app: Hono<AppEnv>, deps: SessionRouteDeps): void {
  const { staff, accounts, links, sessions, catalog } = deps;
  const now = deps.now ?? (() => new Date());

  /** A live session already made with this key: the same request replays it, a different one is refused. */
  async function replay(accountId: string, key: string, fingerprint: string): Promise<CheckoutSession | null> {
    const existing = await sessions.findByIdempotencyKey(accountId, key);
    if (!existing) return null;
    if (now().getTime() - existing.createdAt.getTime() >= IDEMPOTENCY_WINDOW_MS) {
      await sessions.releaseIdempotencyKey(existing.id);
      return null;
    }
    if (existing.idempotencyFingerprint !== fingerprint) {
      throw new ApiError(422, "idempotency_key_reused", "This Idempotency-Key was used with a different request");
    }
    return existing;
  }

  app.post("/v1/checkout_sessions", staff, async (c) => {
    const accountId = c.get("accountId");
    const key = c.req.header("idempotency-key");
    if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
      throw new ApiError(400, "invalid_request", "Idempotency-Key must be 1 to 255 printable ASCII characters");
    }
    const body = await readJson(c, createBody);
    const typed = body.amount === undefined ? null : parsePaymentAmount(body.amount);
    const ttlSeconds = validateSessionTtl(body.session_ttl_seconds);
    const requested = body.store_id ?? null;
    const createdBy = c.get("member")?.id ?? null;
    // Who asks is part of the request: one person never gets back the sale of another.
    const request = [typed === null ? body.items : typed.toString(), requested, ttlSeconds, ...(createdBy === null ? [] : [createdBy])];
    const fingerprint = await sha256Hex(JSON.stringify(request));

    if (key !== undefined) {
      const previous = await replay(accountId, key, fingerprint);
      if (previous) return replayed(c, previous);
    }
    let storeId = await chooseStore(c, requested, (id) => links.storeBelongsTo(accountId, id));
    await assertCanReceive(accounts, accountId);
    let sale: { amount: bigint; items: SessionItem[] | null };
    if (typed !== null) sale = { amount: typed, items: null };
    else {
      storeId ??= await catalog.defaultStore(accountId);
      sale = await priceCart(catalog, { accountId, storeId, cart: body.items!, now: now() });
    }

    try {
      const idempotency = key === undefined ? null : { key, fingerprint };
      const session = await insertSession(
        { sessions, now },
        { accountId, storeId, paymentLinkId: null, createdBy, ...sale, ttlSeconds, idempotency },
      );
      return c.json(sessionJson(session), 201);
    } catch (error) {
      // A concurrent request with the same key won the insert, or took the last items: answer with its session.
      const taken = (error instanceof SessionConflict && error.kind === "idempotency_key") || (error instanceof ApiError && error.code === "out_of_stock");
      if (key !== undefined && taken) {
        const winner = await replay(accountId, key, fingerprint);
        if (winner) return replayed(c, winner);
      }
      throw error;
    }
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
