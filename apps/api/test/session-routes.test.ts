import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import type { CatalogRepository } from "../src/catalog-repository";
import type { PaymentLinkRepository } from "../src/link-repository";
import type { Repository } from "../src/repository";
import type { CheckoutSession, NewCheckoutSession, SessionRepository } from "../src/session-repository";
import { mountSessionRoutes } from "../src/session-routes";

const ACCOUNT = "acct_1";
const NOW = new Date("2026-12-19T12:00:00Z");

/** The routes over in-memory repositories: no Postgres needed. */
function setup() {
  const stored = new Map<string, CheckoutSession>();
  const sessions = {
    async createSession(s: NewCheckoutSession) {
      const session: CheckoutSession = {
        ...s,
        items: s.items ?? null,
        storeId: s.storeId ?? "store_main",
        status: "created",
        paidTotal: 0n,
        overpaidAmount: 0n,
        idempotencyFingerprint: s.idempotency?.fingerprint ?? null,
      };
      stored.set(`${s.accountId}:${s.idempotency?.key ?? s.id}`, session);
      return session;
    },
    async findByIdempotencyKey(accountId: string, key: string) {
      return stored.get(`${accountId}:${key}`) ?? null;
    },
  } as unknown as SessionRepository;
  const accounts = {
    async getAccount() {
      return { payoutDestinations: { "stellar:testnet": { address: "G", memo: null } } };
    },
  } as unknown as Repository;
  const app = createApp((root) =>
    mountSessionRoutes(root, {
      staff: async (c, next) => {
        c.set("accountId", ACCOUNT);
        await next();
      },
      accounts,
      links: {} as PaymentLinkRepository,
      sessions,
      catalog: {} as CatalogRepository,
      now: () => NOW,
    }),
  );
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.request("/v1/checkout_sessions", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  return { post, stored };
}

describe("POST /v1/checkout_sessions idempotency headers", () => {
  test("only a replayed response carries Idempotent-Replayed: true", async () => {
    const { post, stored } = setup();
    const first = await post({ amount: "5.00" }, { "idempotency-key": "order-1" });
    expect(first.status).toBe(201);
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    const again = await post({ amount: "5.00" }, { "idempotency-key": "order-1" });
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await again.json()).toEqual(await first.json());
    expect(stored.size).toBe(1);
  });

  test("a request without a key is never marked as replayed", async () => {
    const { post } = setup();
    expect((await post({ amount: "5.00" })).headers.get("idempotent-replayed")).toBeNull();
    expect((await post({ amount: "5.00" })).headers.get("idempotent-replayed")).toBeNull();
  });

  test("an empty Idempotency-Key is a 400 and creates nothing", async () => {
    const { post, stored } = setup();
    const res = await post({ amount: "5.00" }, { "idempotency-key": "" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("invalid_request");
    expect(res.headers.get("idempotent-replayed")).toBeNull();
    expect(stored.size).toBe(0);
  });
});
