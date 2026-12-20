import { parsePaymentAmount, validateSessionTtl } from "@capipay/domain";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, readJson, type AppEnv } from "./app";
import { sha256Hex } from "./auth";
import type { PaymentLinkRepository } from "./link-repository";
import { assertCanReceive } from "./link-routes";
import type { Repository } from "./repository";
import { SessionConflict, type CheckoutSession, type SessionRepository } from "./session-repository";
import { eventJson, insertSession, sessionJson } from "./sessions";

const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

export interface SessionRouteDeps {
  merchant: MiddlewareHandler<AppEnv>;
  accounts: Repository;
  links: PaymentLinkRepository;
  sessions: SessionRepository;
  now?: () => Date;
}

const createBody = z.object({
  amount: z.string(),
  store_id: z.string().nullable().optional(),
  session_ttl_seconds: z.number().optional(),
});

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
  const { merchant, accounts, links, sessions } = deps;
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

  app.post("/v1/checkout_sessions", merchant, async (c) => {
    const accountId = c.get("accountId");
    const key = c.req.header("idempotency-key");
    if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
      throw new ApiError(400, "invalid_request", "Idempotency-Key must be 1 to 255 printable ASCII characters");
    }
    const body = await readJson(c, createBody);
    const amount = parsePaymentAmount(body.amount);
    const ttlSeconds = validateSessionTtl(body.session_ttl_seconds);
    const storeId = body.store_id ?? null;
    const fingerprint = await sha256Hex(JSON.stringify([amount.toString(), storeId, ttlSeconds]));

    if (key !== undefined) {
      const previous = await replay(accountId, key, fingerprint);
      if (previous) return replayed(c, previous);
    }
    if (storeId !== null && !(await links.storeBelongsTo(accountId, storeId))) {
      throw new ApiError(422, "invalid_store", "The store does not exist on this account");
    }
    await assertCanReceive(accounts, accountId);

    try {
      const idempotency = key === undefined ? null : { key, fingerprint };
      const session = await insertSession(
        { sessions, now },
        { accountId, storeId, paymentLinkId: null, amount, ttlSeconds, idempotency },
      );
      return c.json(sessionJson(session), 201);
    } catch (error) {
      // A concurrent request with the same key won the insert: answer with its session.
      if (key !== undefined && error instanceof SessionConflict && error.kind === "idempotency_key") {
        const winner = await replay(accountId, key, fingerprint);
        if (winner) return replayed(c, winner);
      }
      throw error;
    }
  });

  app.get("/v1/checkout_sessions/:id", merchant, async (c) => {
    const session = await sessions.getSession(c.get("accountId"), c.req.param("id"));
    if (!session) throw notFound();
    return c.json(sessionJson(session));
  });

  app.get("/v1/checkout_sessions/:id/events", merchant, async (c) => {
    const session = await sessions.getSession(c.get("accountId"), c.req.param("id"));
    if (!session) throw notFound();
    return c.json({ data: (await sessions.listEvents(session.id)).map(eventJson) });
  });
}
