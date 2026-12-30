import { describe, expect, test } from "bun:test";
import { memoReference } from "@capipay/domain";
import { STELLAR_TESTNET } from "../src/networks";
import { createSessionRepository, SessionConflict } from "../src/session-repository";
import { useApi } from "./api";
import { hasDatabase } from "./db";

describe.skipIf(!hasDatabase)("checkout sessions API", () => {
  const { db, call, newAccount, newMerchant } = useApi();
  const create = (key: string, body: unknown, headers: Record<string, string> = {}) =>
    call("POST", "/v1/checkout_sessions", key, body, headers);

  test("creates a session in created, without payment instructions", async () => {
    const { api_key } = await newMerchant();
    const before = Date.now();
    const res = await create(api_key, { amount: "18.00" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: "created",
      amount: "18.00",
      paid_total: "0.00",
      overpaid_amount: "0.00",
      currency: "USDC",
      payment_link_id: null,
      store_id: expect.stringMatching(/^store_/),
      created_by: null,
    });
    expect(res.body.id).toMatch(/^cs_[a-z2-7]{26}$/);
    expect(res.body.memo).toMatch(/^[1-9]\d*$/);
    expect(res.body.instructions).toBeUndefined();
    const ttl = Date.parse(res.body.expires_at) - Date.parse(res.body.created_at);
    expect(ttl).toBe(600_000);
    expect(Date.parse(res.body.created_at)).toBeGreaterThanOrEqual(before - 1000);
  });

  test("gives every session its own memo", async () => {
    const { api_key } = await newMerchant();
    const memos = new Set<string>();
    for (let i = 0; i < 5; i++) memos.add((await create(api_key, { amount: "1.00" })).body.memo);
    expect(memos.size).toBe(5);
  });

  test("validates amount, TTL, store and payout address", async () => {
    const { api_key } = await newMerchant();
    expect((await create(api_key, { amount: "0.05" })).body.error.code).toBe("invalid_amount");
    expect((await create(api_key, { amount: "1.00", session_ttl_seconds: 60 })).body.error.code).toBe("invalid_session_ttl");
    expect((await create(api_key, { amount: "1.00", store_id: "store_nope" })).body.error.code).toBe("invalid_store");
    const bare = await newAccount();
    expect((await create(bare.api_key, { amount: "1.00" })).body.error.code).toBe("payout_address_required");
  });

  test("records the creation in the timeline", async () => {
    const { api_key } = await newMerchant();
    const session = (await create(api_key, { amount: "1.00" })).body;
    const events = await call("GET", `/v1/checkout_sessions/${session.id}/events`, api_key);
    expect(events.status).toBe(200);
    expect(events.body.data).toHaveLength(1);
    expect(events.body.data[0]).toMatchObject({ from_status: null, to_status: "created" });
    expect(events.body.data[0].created_at).toBeString();
  });

  test("reads only the caller's sessions and their events", async () => {
    const owner = await newMerchant();
    const session = (await create(owner.api_key, { amount: "1.00" })).body;
    expect((await call("GET", `/v1/checkout_sessions/${session.id}`, owner.api_key)).body).toEqual(session);
    const other = await newMerchant();
    expect((await call("GET", `/v1/checkout_sessions/${session.id}`, other.api_key)).status).toBe(404);
    expect((await call("GET", `/v1/checkout_sessions/${session.id}/events`, other.api_key)).status).toBe(404);
  });

  describe("Idempotency-Key", () => {
    test("a repeat with the same key and body returns the first session", async () => {
      const { api_key } = await newMerchant();
      const first = await create(api_key, { amount: "5.00" }, { "idempotency-key": "order-1" });
      const again = await create(api_key, { amount: "5.00" }, { "idempotency-key": "order-1" });
      expect(again.status).toBe(201);
      expect(again.body).toEqual(first.body);
      const [row] = await db.sql()`select count(*)::int as n from checkout_sessions where idempotency_key = 'order-1'`;
      expect(row?.n).toBe(1);
    });

    test("concurrent repeats all answer 201 with one session; only the creator is not a replay", async () => {
      const { api_key } = await newMerchant();
      const results = await Promise.all(
        Array.from({ length: 4 }, () => create(api_key, { amount: "5.00" }, { "idempotency-key": "race" })),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(results.filter((r) => r.headers.get("idempotent-replayed") === null)).toHaveLength(1);
      expect(results.filter((r) => r.headers.get("idempotent-replayed") === "true")).toHaveLength(3);
      const [row] = await db.sql()`select count(*)::int as n from checkout_sessions where idempotency_key = 'race'`;
      expect(row?.n).toBe(1);
    });

    test("marks only the replayed response with Idempotent-Replayed", async () => {
      const { api_key } = await newMerchant();
      const first = await create(api_key, { amount: "5.00" }, { "idempotency-key": "hdr" });
      const again = await create(api_key, { amount: "5.00" }, { "idempotency-key": "hdr" });
      expect(first.headers.get("idempotent-replayed")).toBeNull();
      expect(again.headers.get("idempotent-replayed")).toBe("true");
    });

    test("the same key with a different body is rejected", async () => {
      const { api_key } = await newMerchant();
      await create(api_key, { amount: "5.00" }, { "idempotency-key": "order-2" });
      const res = await create(api_key, { amount: "6.00" }, { "idempotency-key": "order-2" });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("idempotency_key_reused");
    });

    test("keys are per account", async () => {
      const a = await newMerchant();
      const b = await newMerchant();
      const first = await create(a.api_key, { amount: "5.00" }, { "idempotency-key": "shared" });
      const second = await create(b.api_key, { amount: "5.00" }, { "idempotency-key": "shared" });
      expect(second.body.id).not.toBe(first.body.id);
    });

    test("after 24 hours the key creates a new session", async () => {
      const { api_key } = await newMerchant();
      const first = await create(api_key, { amount: "5.00" }, { "idempotency-key": "old" });
      await db.sql()`update checkout_sessions set created_at = created_at - interval '25 hours' where id = ${first.body.id}`;
      const second = await create(api_key, { amount: "5.00" }, { "idempotency-key": "old" });
      expect(second.body.id).not.toBe(first.body.id);
    });

    test("rejects an empty or oversized key", async () => {
      const { api_key } = await newMerchant();
      const empty = await create(api_key, { amount: "5.00" }, { "idempotency-key": "" });
      expect(empty.status).toBe(400);
      expect(empty.body.error.code).toBe("invalid_request");
      expect((await create(api_key, { amount: "5.00" }, { "idempotency-key": "x".repeat(256) })).status).toBe(400);
    });
  });

  describe("unique constraints (real Postgres)", () => {
    const stellarReference = (memo: bigint) => ({ network: STELLAR_TESTNET, ...memoReference(memo) });

    async function newSession(accountId: string, over: Record<string, unknown> = {}) {
      const createdAt = new Date();
      return {
        id: `cs_${crypto.randomUUID().replaceAll("-", "").slice(0, 26)}`,
        accountId,
        storeId: null,
        paymentLinkId: null,
        createdBy: null,
        amount: 10_000_000n,
        references: [stellarReference(1234567890123n)],
        expiresAt: new Date(createdAt.getTime() + 600_000),
        createdAt,
        idempotency: null,
        ...over,
      };
    }

    test("a taken memo raises SessionConflict(reference) and leaves one row and one event", async () => {
      const { account } = await newMerchant();
      const repo = createSessionRepository(db.sql());
      const first = await newSession(account.id, { references: [stellarReference(987654321n)] });
      await repo.createSession(first);
      const second = await newSession(account.id, { references: [stellarReference(987654321n)] });
      const error = await repo.createSession(second).catch((e) => e);
      expect(error).toBeInstanceOf(SessionConflict);
      expect((error as SessionConflict).kind).toBe("reference");
      const [rows] = await db.sql()`select count(*)::int as n from session_references where value = '987654321'`;
      expect(rows?.n).toBe(1);
      const [events] = await db.sql()`select count(*)::int as n from session_events where session_id = ${first.id}`;
      expect(events?.n).toBe(1);
      // The losing insert rolled back with its first event.
      const [lost] = await db.sql()`select count(*)::int as n from session_events where session_id = ${second.id}`;
      expect(lost?.n).toBe(0);
    });

    test("a taken idempotency key raises SessionConflict(idempotency_key)", async () => {
      const { account } = await newMerchant();
      const repo = createSessionRepository(db.sql());
      const idempotency = { key: "dup", fingerprint: "f".repeat(64) };
      await repo.createSession(await newSession(account.id, { references: [stellarReference(111n)], idempotency }));
      const error = await repo.createSession(await newSession(account.id, { references: [stellarReference(222n)], idempotency })).catch((e) => e);
      expect(error).toBeInstanceOf(SessionConflict);
      expect((error as SessionConflict).kind).toBe("idempotency_key");
    });
  });
});
