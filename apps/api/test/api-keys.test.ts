import { describe, expect, test } from "bun:test";
import { createApiKeyRepository } from "../src/api-key-repository";
import { hashApiKey } from "../src/auth";
import { ADDRESS, useApi, type Json } from "./api";
import { browser } from "./browser";
import { hasDatabase } from "./db";
import { fakeGoogle } from "./google-keys";

const google = await fakeGoogle();

describe.skipIf(!hasDatabase)("API keys", () => {
  const api = useApi({ googleKeys: async () => [google.publicKey] });
  const { db, call, newAccount, newMerchant } = api;

  const create = async (key: string, scope: string, name = "Server") => {
    const res = await call("POST", "/v1/api_keys", key, { name, scope });
    expect(res.status).toBe(201);
    return res.body as Json & { id: string; api_key: string };
  };
  const list = async (key: string) => (await call("GET", "/v1/api_keys", key)).body.data as Json[];
  const revoke = (key: string, id: string) => call("POST", `/v1/api_keys/${id}/revoke`, key);
  const works = async (key: string) => (await call("GET", "/v1/account", key)).status === 200;

  /**
   * Makes two changes to the keys of one account overlap: no key can be written until each of them has read the account
   * and waits for a lock, so the result does not depend on which one is faster.
   */
  async function overlap<T>(first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> {
    const sql = db.sql();
    const bothWait = async () => {
      const [row] = await sql`
        select count(distinct pid)::int as n from pg_locks
        where not granted and pid in (select pid from pg_locks where relation = 'accounts'::regclass)
      `;
      return row?.n === 2;
    };
    let results: Promise<[T, T]> | undefined;
    await sql.begin(async (tx) => {
      await tx`lock table api_keys in exclusive mode`;
      results = Promise.all([first(), second()]);
      for (let i = 0; !(await bothWait()); i++) {
        if (i === 100) throw new Error("The two requests never ran at the same time");
        await Bun.sleep(20);
      }
    });
    return results!;
  }

  test("the first key of an account is an owner key", async () => {
    const { api_key } = await newAccount();
    expect(await list(api_key)).toEqual([
      { id: expect.stringMatching(/^key_/), name: "Initial key", scope: "owner", created_at: expect.any(String), revoked_at: null },
    ]);
  });

  test("a new key is shown once, works at once and is stored only as a hash", async () => {
    const { api_key } = await newAccount();
    const { api_key: secret, ...created } = await create(api_key, "payments", "My shop");
    expect(secret).toMatch(/^cpk_test_[a-z2-7]{52}$/);
    expect(created).toEqual({
      id: expect.stringMatching(/^key_/),
      name: "My shop",
      scope: "payments",
      created_at: expect.any(String),
      revoked_at: null,
    });
    expect(await works(secret)).toBe(true);

    const listed = await list(api_key);
    expect(listed).toHaveLength(2);
    expect(listed[1]).toEqual(created);
    const [row] = await db.sql()`select key_hash from api_keys where id = ${created.id!}`;
    expect(row!.key_hash).toBe(await hashApiKey(secret));
  });

  test("rejects a missing or unknown scope and an empty name", async () => {
    const { api_key } = await newAccount();
    for (const body of [{ name: "x" }, { name: "x", scope: "admin" }, { name: " ", scope: "payments" }]) {
      expect((await call("POST", "/v1/api_keys", api_key, body)).status).toBe(400);
    }
    expect(await list(api_key)).toHaveLength(1);
  });

  test("every endpoint needs an API key", async () => {
    expect((await call("POST", "/v1/api_keys", undefined, { name: "x", scope: "payments" })).status).toBe(401);
    expect((await call("GET", "/v1/api_keys")).status).toBe(401);
    expect((await call("POST", "/v1/api_keys/key_x/revoke")).status).toBe(401);
  });

  test("a payments key takes payments", async () => {
    const { api_key } = await newMerchant();
    const { api_key: payments } = await create(api_key, "payments");
    expect(await works(payments)).toBe(true);
    expect((await call("POST", "/v1/stores", payments, { name: "Centro" })).status).toBe(201);
    expect((await call("GET", "/v1/stores", payments)).status).toBe(200);
    const link = await call("POST", "/v1/payment_links", payments, { name: "Latte", amount: "4.50" });
    expect(link.status).toBe(201);
    expect((await call("GET", "/v1/payment_links", payments)).status).toBe(200);
    expect((await call("POST", `/v1/payment_links/${link.body.id}/deactivate`, payments)).status).toBe(200);
    const session = await call("POST", "/v1/checkout_sessions", payments, { amount: "4.50" });
    expect(session.status).toBe(201);
    expect((await call("GET", `/v1/checkout_sessions/${session.body.id}/events`, payments)).status).toBe(200);
  });

  test("a payments key cannot change where the money goes, the keys or the webhooks", async () => {
    const { api_key } = await newMerchant();
    const { id, api_key: payments } = await create(api_key, "payments");
    const endpoint = await call("POST", "/v1/webhook_endpoints", api_key, { url: "https://example.com/hooks" });
    const [initial] = await list(api_key);
    const refused: [string, string, unknown?][] = [
      ["PUT", "/v1/account/payout_address", { address: ADDRESS, memo: { type: "id", value: "7" } }],
      ["POST", "/v1/api_keys", { name: "x", scope: "owner" }],
      ["GET", "/v1/api_keys"],
      ["POST", `/v1/api_keys/${initial!.id}/revoke`],
      ["POST", `/v1/api_keys/${id}/revoke`],
      ["POST", "/v1/webhook_endpoints", { url: "https://example.org/" }],
      ["GET", "/v1/webhook_endpoints"],
      ["GET", `/v1/webhook_endpoints/${endpoint.body.id}/deliveries`],
      ["DELETE", `/v1/webhook_endpoints/${endpoint.body.id}`],
    ];
    for (const [method, path, body] of refused) {
      const res = await call(method, path, payments, body);
      expect([method, path, res.status, res.body.error?.code]).toEqual([method, path, 403, "insufficient_scope"]);
    }
    expect((await call("GET", "/v1/account", api_key)).body.payout_address).toEqual({ address: ADDRESS, memo: null });
    expect(await list(api_key)).toHaveLength(2);
    expect((await call("GET", "/v1/webhook_endpoints", api_key)).body.data).toHaveLength(1);
  });

  test("a signed-in owner changes the payout address and the webhooks, but not the API keys", async () => {
    const page = browser(api, google);
    await page.owner("owner-without-a-key");
    expect((await page.call("PUT", "/v1/account/payout_address", { address: ADDRESS })).status).toBe(200);
    const endpoint = await page.call("POST", "/v1/webhook_endpoints", { url: "https://example.com/hooks" });
    expect(endpoint.status).toBe(201);
    expect((await page.call("GET", "/v1/webhook_endpoints")).body.data).toHaveLength(1);
    expect((await page.call("DELETE", `/v1/webhook_endpoints/${endpoint.body.id}`)).status).toBeLessThan(300);

    const refused: [string, string, unknown?][] = [
      ["POST", "/v1/api_keys", { name: "x", scope: "owner" }],
      ["GET", "/v1/api_keys"],
      ["POST", "/v1/api_keys/key_x/revoke"],
    ];
    for (const [method, path, body] of refused) {
      const res = await page.call(method, path, body);
      expect([method, path, res.status, res.body.error?.code]).toEqual([method, path, 403, "insufficient_scope"]);
    }
  });

  test("a revoked key stops working at once, and revoking it again changes nothing", async () => {
    const { api_key } = await newAccount();
    const { id, api_key: payments } = await create(api_key, "payments");
    const first = await revoke(api_key, id);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ id, scope: "payments", revoked_at: expect.any(String) });
    expect(first.body.api_key).toBeUndefined();
    expect(await works(payments)).toBe(false);
    expect(await works(api_key)).toBe(true);
    expect((await revoke(api_key, id)).body).toEqual(first.body);
  });

  test("an owner key is rotated: the new one replaces the old one", async () => {
    const { api_key: old } = await newAccount();
    const [initial] = await list(old);
    const { api_key: next } = await create(old, "owner", "New owner");
    expect((await revoke(next, initial!.id)).status).toBe(200);
    expect(await works(old)).toBe(false);
    expect(await works(next)).toBe(true);
  });

  test("the last owner key cannot be revoked, whatever other keys there are", async () => {
    const { api_key } = await newAccount();
    await create(api_key, "payments");
    const [initial] = await list(api_key);
    const res = await revoke(api_key, initial!.id);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("last_owner_key");
    expect(await works(api_key)).toBe(true);
  });

  test("two owner keys that revoke each other at once leave one", async () => {
    const { api_key: a } = await newAccount();
    const [first] = await list(a);
    const { id, api_key: b } = await create(a, "owner");
    const results = await overlap(
      () => revoke(a, id),
      () => revoke(b, first!.id),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect([await works(a), await works(b)].filter(Boolean)).toHaveLength(1);
  });

  test("another account's key does not exist", async () => {
    const mine = await newAccount();
    const other = await newAccount();
    const { id, api_key } = await create(other.api_key, "payments");
    expect((await revoke(mine.api_key, id)).status).toBe(404);
    expect((await revoke(mine.api_key, "key_missing")).status).toBe(404);
    expect(await works(api_key)).toBe(true);
    expect(await list(mine.api_key)).toHaveLength(1);
  });

  test("an account holds at most 10 active keys, also when they are requested at once", async () => {
    const { api_key } = await newAccount();
    const results = await Promise.all(Array.from({ length: 12 }, () => call("POST", "/v1/api_keys", api_key, { name: "x", scope: "payments" })));
    expect(results.map((r) => r.status).sort()).toEqual([...Array<number>(9).fill(201), 422, 422, 422]);
    expect(results.find((r) => r.status === 422)!.body.error.code).toBe("api_key_limit");
    // A revoked key frees its place.
    await revoke(api_key, results.find((r) => r.status === 201)!.body.id);
    await create(api_key, "payments");
  });

  test("two requests for the last place at once get one key", async () => {
    const { api_key } = await newAccount();
    for (let i = 0; i < 8; i++) await create(api_key, "payments");
    const add = () => call("POST", "/v1/api_keys", api_key, { name: "x", scope: "payments" });
    expect((await overlap(add, add)).map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await list(api_key)).toHaveLength(10);
  });

  test("a key revoked while its request was running neither creates nor revokes keys", async () => {
    const { account, api_key } = await newAccount();
    const [initial] = await list(api_key);
    const stolen = await create(api_key, "owner");
    await revoke(api_key, stolen.id);
    // What the routes call once the key passed the authentication, just before it was revoked.
    const keys = createApiKeyRepository(db.sql());
    const actor = { accountId: account.id as string, keyId: stolen.id };
    expect(await keys.createKey(actor, { id: "key_late", name: "x", scope: "owner", keyHash: "0".repeat(64) })).toBe("actor_revoked");
    expect(await keys.revokeKey(actor, initial!.id)).toBe("actor_revoked");
    expect(await works(api_key)).toBe(true);
    expect(await list(api_key)).toHaveLength(2);
  });
});
