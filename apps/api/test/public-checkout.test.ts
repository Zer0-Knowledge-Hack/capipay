import { describe, expect, test } from "bun:test";
import { useApi, type Json } from "./api";
import { muxedAddress } from "../src/networks";
import { hasDatabase } from "./db";
import { RECEIVING } from "./fakes";

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ip = (address: string) => ({ "cf-connecting-ip": address });

describe.skipIf(!hasDatabase)("public checkout", () => {
  const { db, call, newMerchant, openLinkLimiter, checkoutLimiter } = useApi({ openLink: 10, checkout: 60 });

  async function newLink(amount = "18.00") {
    const merchant = await newMerchant();
    const link = (await call("POST", "/v1/payment_links", merchant.api_key, { name: "Menu", amount })).body;
    return { ...merchant, link };
  }

  const open = (linkId: string, from = "198.51.100.1") => call("POST", `/v1/public/payment_links/${linkId}/sessions`, undefined, undefined, ip(from));
  const view = (sessionId: string, from = "198.51.100.1") => call("GET", `/v1/public/checkout_sessions/${sessionId}`, undefined, undefined, ip(from));

  describe("opening a payment link", () => {
    test("creates a pending session and returns the payment instructions", async () => {
      const { link } = await newLink();
      const res = await open(link.id);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: "pending", amount: "18.00", paid_total: "0.00", currency: "USDC" });
      const memo = res.body.instructions.memo;
      expect(memo).toMatch(/^[1-9]\d*$/);
      expect(res.body.instructions).toEqual({
        network: "testnet",
        destination: RECEIVING,
        muxed_destination: muxedAddress(RECEIVING, BigInt(memo)),
        amount: "18.00",
        asset_code: "USDC",
        asset_issuer: ISSUER,
        memo,
        memo_type: "MEMO_ID",
        sep7_uri:
          `web+stellar:pay?destination=${RECEIVING}&amount=18.00&asset_code=USDC&asset_issuer=${ISSUER}` +
          `&memo=${memo}&memo_type=MEMO_ID&network_passphrase=Test%20SDF%20Network%20%3B%20September%202015`,
      });
    });

    test("uses the link's TTL and records created then pending", async () => {
      const { api_key, link } = await newLink();
      const session = (await open(link.id)).body;
      const ttl = Date.parse(session.expires_at) - Date.now();
      expect(ttl).toBeGreaterThan(590_000);
      expect(ttl).toBeLessThanOrEqual(600_000);
      const events = (await call("GET", `/v1/checkout_sessions/${session.id}/events`, api_key)).body.data;
      expect(events.map((e: Json) => [e.from_status, e.to_status])).toEqual([
        [null, "created"],
        ["created", "pending"],
      ]);
      const merchantView = (await call("GET", `/v1/checkout_sessions/${session.id}`, api_key)).body;
      expect(merchantView.payment_link_id).toBe(link.id);
    });

    test("shows the buyer no merchant data", async () => {
      const { account, link } = await newLink();
      const res = await open(link.id);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(account.id);
      expect(Object.keys(res.body).sort()).toEqual(["amount", "currency", "expires_at", "id", "instructions", "items", "paid_total", "status"]);
    });

    test("is 404 for an unknown link and 410 for a deactivated one", async () => {
      expect((await open("plink_unknown")).status).toBe(404);
      const { api_key, link } = await newLink();
      await call("POST", `/v1/payment_links/${link.id}/deactivate`, api_key);
      const res = await open(link.id);
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe("link_inactive");
    });

    test("allows 10 opens a minute per IP and link, then answers 429", async () => {
      const { link } = await newLink();
      for (let i = 0; i < 10; i++) expect((await open(link.id, "203.0.113.7")).status).toBe(201);
      const limited = await open(link.id, "203.0.113.7");
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe("rate_limited");
      expect((await open(link.id, "203.0.113.8")).status).toBe(201);
      expect(openLinkLimiter.keys).toContain(`203.0.113.7:${link.id}`);
    });
  });

  describe("viewing a checkout session", () => {
    test("serving the instructions moves an API-created session to pending", async () => {
      const { api_key } = await newMerchant();
      const created = (await call("POST", "/v1/checkout_sessions", api_key, { amount: "2.50" })).body;
      const res = await view(created.id);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("pending");
      expect(res.body.instructions.memo).toBe(created.memo);
      expect(res.body.instructions.amount).toBe("2.50");
      const again = await view(created.id);
      expect(again.body).toEqual(res.body);
      const events = (await call("GET", `/v1/checkout_sessions/${created.id}/events`, api_key)).body.data;
      expect(events).toHaveLength(2);
    });

    test("asks only for what is still due on a partially paid session", async () => {
      const { link } = await newLink("10.00");
      const session = (await open(link.id)).body;
      await db.sql()`update checkout_sessions set status = 'partially_paid', paid_total = 40000000 where id = ${session.id}`;
      const res = await view(session.id);
      expect(res.body.paid_total).toBe("4.00");
      expect(res.body.instructions.amount).toBe("6.00");
      expect(res.body.instructions.sep7_uri).toContain("&amount=6.00&");
    });

    test("serves no instructions once a session is past its expiry, and leaves it in created", async () => {
      const { api_key } = await newMerchant();
      const created = (await call("POST", "/v1/checkout_sessions", api_key, { amount: "1.00" })).body;
      await db.sql()`update checkout_sessions set created_at = created_at - interval '1 hour', expires_at = now() where id = ${created.id}`;
      const res = await view(created.id);
      expect(res.body.status).toBe("created");
      expect(res.body.instructions).toBeNull();
    });

    test("serves no instructions for a paid session", async () => {
      const { link } = await newLink();
      const session = (await open(link.id)).body;
      await db.sql()`update checkout_sessions set status = 'paid', paid_total = amount where id = ${session.id}`;
      const res = await view(session.id);
      expect(res.body.status).toBe("paid");
      expect(res.body.instructions).toBeNull();
    });

    test("is 404 for an unknown session", async () => {
      expect((await view("cs_unknown")).status).toBe(404);
    });

    test("allows 60 views a minute per IP, then answers 429", async () => {
      const { link } = await newLink();
      const session = (await open(link.id)).body;
      for (let i = 0; i < 60; i++) await view(session.id, "192.0.2.50");
      expect((await view(session.id, "192.0.2.50")).status).toBe(429);
      expect(checkoutLimiter.keys).toContain("192.0.2.50");
    });
  });
});
