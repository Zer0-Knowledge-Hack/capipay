import { describe, expect, test } from "bun:test";
import { useApi, type Json } from "./api";
import { hasDatabase } from "./db";

describe.skipIf(!hasDatabase)("payment links API", () => {
  const { call, newAccount, newMerchant } = useApi();

  test("creates an active link with the default session TTL", async () => {
    const { api_key } = await newMerchant();
    const res = await call("POST", "/v1/payment_links", api_key, { name: "Latte", amount: "4.50" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: "Latte",
      amount: "4.50",
      currency: "USDC",
      store_id: expect.stringMatching(/^store_/),
      session_ttl_seconds: 600,
      active: true,
      deactivated_at: null,
    });
    expect(res.body.id).toMatch(/^plink_[a-z2-7]{26}$/);
  });

  test("keeps the amount exact to 7 decimals", async () => {
    const { api_key } = await newMerchant();
    const res = await call("POST", "/v1/payment_links", api_key, { name: "x", amount: "1234.5678901" });
    expect(res.body.amount).toBe("1234.5678901");
  });

  test("attaches a store of the same account and a custom TTL", async () => {
    const { api_key } = await newMerchant();
    const store = (await call("POST", "/v1/stores", api_key, { name: "Miraflores" })).body;
    const res = await call("POST", "/v1/payment_links", api_key, { name: "x", amount: "1.00", store_id: store.id, session_ttl_seconds: 300 });
    expect(res.status).toBe(201);
    expect(res.body.store_id).toBe(store.id);
    expect(res.body.session_ttl_seconds).toBe(300);
  });

  test("needs a payout address", async () => {
    const { api_key } = await newAccount();
    const res = await call("POST", "/v1/payment_links", api_key, { name: "x", amount: "1.00" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("payout_address_required");
  });

  const invalid: Array<[string, Json, number, string]> = [
    ["an amount under 0.10", { name: "x", amount: "0.09" }, 422, "invalid_amount"],
    ["more than 7 decimals", { name: "x", amount: "1.00000001" }, 422, "invalid_amount"],
    ["a number instead of a string", { name: "x", amount: 1 }, 400, "invalid_request"],
    ["a TTL under 5 minutes", { name: "x", amount: "1.00", session_ttl_seconds: 299 }, 422, "invalid_session_ttl"],
    ["a TTL over 24 hours", { name: "x", amount: "1.00", session_ttl_seconds: 86401 }, 422, "invalid_session_ttl"],
    ["an empty name", { name: "", amount: "1.00" }, 400, "invalid_request"],
  ];
  for (const [name, body, status, code] of invalid) {
    test(`rejects ${name}`, async () => {
      const { api_key } = await newMerchant();
      const res = await call("POST", "/v1/payment_links", api_key, body);
      expect(res.status).toBe(status);
      expect(res.body.error.code).toBe(code);
    });
  }

  test("rejects another account's store", async () => {
    const other = await newMerchant();
    const store = (await call("POST", "/v1/stores", other.api_key, { name: "Not yours" })).body;
    const { api_key } = await newMerchant();
    const res = await call("POST", "/v1/payment_links", api_key, { name: "x", amount: "1.00", store_id: store.id });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("invalid_store");
  });

  test("gets and lists only the caller's links, newest first", async () => {
    const mine = await newMerchant();
    const other = await newMerchant();
    const a = (await call("POST", "/v1/payment_links", mine.api_key, { name: "A", amount: "1.00" })).body;
    const b = (await call("POST", "/v1/payment_links", mine.api_key, { name: "B", amount: "2.00" })).body;
    await call("POST", "/v1/payment_links", other.api_key, { name: "C", amount: "3.00" });

    expect((await call("GET", `/v1/payment_links/${a.id}`, mine.api_key)).body).toEqual(a);
    const list = await call("GET", "/v1/payment_links", mine.api_key);
    expect(list.body.data.map((l: Json) => l.id)).toEqual([b.id, a.id]);

    const foreign = await call("GET", `/v1/payment_links/${a.id}`, other.api_key);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe("not_found");
  });

  test("deactivates a link once; deactivating again changes nothing", async () => {
    const { api_key } = await newMerchant();
    const link = (await call("POST", "/v1/payment_links", api_key, { name: "x", amount: "1.00" })).body;
    const first = await call("POST", `/v1/payment_links/${link.id}/deactivate`, api_key);
    expect(first.status).toBe(200);
    expect(first.body.active).toBe(false);
    expect(first.body.deactivated_at).toBeString();
    const second = await call("POST", `/v1/payment_links/${link.id}/deactivate`, api_key);
    expect(second.body).toEqual(first.body);
  });

  test("cannot deactivate another account's link", async () => {
    const owner = await newMerchant();
    const link = (await call("POST", "/v1/payment_links", owner.api_key, { name: "x", amount: "1.00" })).body;
    const other = await newMerchant();
    expect((await call("POST", `/v1/payment_links/${link.id}/deactivate`, other.api_key)).status).toBe(404);
    expect((await call("GET", `/v1/payment_links/${link.id}`, owner.api_key)).body.active).toBe(true);
  });

  test("needs an API key", async () => {
    expect((await call("GET", "/v1/payment_links")).status).toBe(401);
    expect((await call("POST", "/v1/payment_links", undefined, { name: "x", amount: "1.00" })).status).toBe(401);
  });
});
