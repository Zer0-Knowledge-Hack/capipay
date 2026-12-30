import { describe, expect, test } from "bun:test";
import { createApp, requireApiKey } from "../src/app";
import { createRepository } from "../src/repository";
import { mountRoutes } from "../src/routes";
import { hasDatabase, useTestDatabase } from "./db";
import { fakeLimiter } from "./fakes";

const ADMIN = "a".repeat(40);
const ADDRESS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

type Json = Record<string, any>;

describe.skipIf(!hasDatabase)("accounts and stores API", () => {
  const db = useTestDatabase();
  const app = () => {
    const repository = createRepository(db.sql());
    const merchant = requireApiKey({
      apiKeyLimiter: fakeLimiter(),
      findAccountIdByKeyHash: (hash) => repository.findAccountIdByKeyHash(hash),
    });
    return createApp((root) => mountRoutes(root, { merchant, staff: merchant, adminToken: ADMIN, repository }));
  };

  async function call(method: string, path: string, token?: string, body?: unknown) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await app().request(path, init);
    return { status: res.status, body: (await res.json()) as Json };
  }

  async function newAccount(name = "Cafe Lima") {
    const res = await call("POST", "/v1/accounts", ADMIN, { name });
    expect(res.status).toBe(201);
    return res.body as { account: Json; api_key: string };
  }

  describe("POST /v1/accounts", () => {
    test("creates an account and returns its API key once", async () => {
      const { account, api_key } = await newAccount();
      expect(account.id).toMatch(/^acct_[a-z2-7]{26}$/);
      expect(account.name).toBe("Cafe Lima");
      expect(account.payout_address).toBeNull();
      expect(api_key).toMatch(/^cpk_test_[a-z2-7]{52}$/);
    });

    test("stores only the hash of the key", async () => {
      const { api_key } = await newAccount();
      const rows = await db.sql()`select key_hash from api_keys`;
      expect(rows.every((r) => r.key_hash !== api_key && /^[0-9a-f]{64}$/.test(r.key_hash))).toBe(true);
    });

    test("needs the admin token", async () => {
      expect((await call("POST", "/v1/accounts", undefined, { name: "x" })).status).toBe(401);
      expect((await call("POST", "/v1/accounts", "b".repeat(40), { name: "x" })).status).toBe(401);
    });

    test("rejects an API key in place of the admin token", async () => {
      const { api_key } = await newAccount();
      expect((await call("POST", "/v1/accounts", api_key, { name: "x" })).status).toBe(401);
    });

    test("rejects a missing or too long name", async () => {
      expect((await call("POST", "/v1/accounts", ADMIN, {})).status).toBe(400);
      expect((await call("POST", "/v1/accounts", ADMIN, { name: "  " })).status).toBe(400);
      expect((await call("POST", "/v1/accounts", ADMIN, { name: "x".repeat(101) })).status).toBe(400);
    });
  });

  describe("GET /v1/account", () => {
    test("returns the account of the key", async () => {
      const { account, api_key } = await newAccount("Tienda Quito");
      const res = await call("GET", "/v1/account", api_key);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(account);
    });

    test("needs an API key; the admin token is not one", async () => {
      expect((await call("GET", "/v1/account")).status).toBe(401);
      expect((await call("GET", "/v1/account", ADMIN)).status).toBe(401);
    });

    test("rejects a revoked API key", async () => {
      const { account, api_key } = await newAccount();
      expect((await call("GET", "/v1/account", api_key)).status).toBe(200);
      await db.sql()`update api_keys set revoked_at = now() where account_id = ${account.id}`;
      const res = await call("GET", "/v1/account", api_key);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("unauthorized");
    });
  });

  describe("PUT /v1/account/payout_address", () => {
    test("sets an address without a memo", async () => {
      const { api_key } = await newAccount();
      const res = await call("PUT", "/v1/account/payout_address", api_key, { address: ADDRESS });
      expect(res.status).toBe(200);
      expect(res.body.payout_address).toEqual({ address: ADDRESS, memo: null });
      expect((await call("GET", "/v1/account", api_key)).body.payout_address).toEqual({ address: ADDRESS, memo: null });
    });

    test("sets an address with an exchange memo, then replaces it", async () => {
      const { api_key } = await newAccount();
      const memo = { type: "id", value: "123456789" };
      expect((await call("PUT", "/v1/account/payout_address", api_key, { address: ADDRESS, memo })).body.payout_address).toEqual({
        address: ADDRESS,
        memo,
      });
      const cleared = await call("PUT", "/v1/account/payout_address", api_key, { address: ADDRESS });
      expect(cleared.body.payout_address).toEqual({ address: ADDRESS, memo: null });
    });

    test("rejects an invalid address with 422", async () => {
      const { api_key } = await newAccount();
      const res = await call("PUT", "/v1/account/payout_address", api_key, { address: `${ADDRESS.slice(0, 55)}A` });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("invalid_address");
    });

    test("rejects an invalid memo with 422 and a malformed one with 400", async () => {
      const { api_key } = await newAccount();
      const tooLong = await call("PUT", "/v1/account/payout_address", api_key, { address: ADDRESS, memo: { type: "text", value: "x".repeat(29) } });
      expect(tooLong.status).toBe(422);
      expect(tooLong.body.error.code).toBe("invalid_memo");
      const badType = await call("PUT", "/v1/account/payout_address", api_key, { address: ADDRESS, memo: { type: "hash", value: "x" } });
      expect(badType.status).toBe(400);
    });

    test("changes only the caller's account", async () => {
      const first = await newAccount();
      const second = await newAccount();
      await call("PUT", "/v1/account/payout_address", first.api_key, { address: ADDRESS });
      expect((await call("GET", "/v1/account", second.api_key)).body.payout_address).toBeNull();
    });
  });

  describe("stores", () => {
    test("creates stores and lists them oldest first", async () => {
      const { account, api_key } = await newAccount();
      const a = await call("POST", "/v1/stores", api_key, { name: "Miraflores" });
      const b = await call("POST", "/v1/stores", api_key, { name: "Barranco" });
      expect(a.status).toBe(201);
      expect(a.body.id).toMatch(/^store_[a-z2-7]{26}$/);
      expect(a.body.account_id).toBe(account.id);
      const list = await call("GET", "/v1/stores", api_key);
      expect(list.status).toBe(200);
      expect(list.body.data.map((s: Json) => s.name)).toEqual([account.name, "Miraflores", "Barranco"]);
      expect(list.body.data[2]).toEqual(b.body);
    });

    test("never lists another account's stores", async () => {
      const first = await newAccount();
      const second = await newAccount();
      await call("POST", "/v1/stores", first.api_key, { name: "Only mine" });
      expect((await call("GET", "/v1/stores", second.api_key)).body.data.map((s: Json) => s.account_id)).toEqual([second.account.id]);
    });

    test("rejects an empty name and needs an API key", async () => {
      const { api_key } = await newAccount();
      expect((await call("POST", "/v1/stores", api_key, { name: "" })).status).toBe(400);
      expect((await call("POST", "/v1/stores", undefined, { name: "x" })).status).toBe(401);
      expect((await call("GET", "/v1/stores")).status).toBe(401);
    });
  });
});
