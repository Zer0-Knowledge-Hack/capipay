import { memoReference, type PayoutChannel } from "@capipay/domain";
import { Keypair } from "@stellar/stellar-sdk/base";
import { describe, expect, test } from "bun:test";
import { ACCEPTED_TOKENS, STELLAR_TESTNET, TESTNET_USDC } from "../src/networks";
import { processPage } from "../src/payment-processing";
import { createPaymentRepository } from "../src/payment-repository";
import { createPayoutRepository } from "../src/payout-repository";
import { payoutJson, type MerchantPayout } from "../src/payout-routes";
import { createStellarPayouts } from "../src/stellar-payouts";
import { ADDRESS, useApi, type Json } from "./api";
import { hasDatabase } from "./db";

const TOKEN = ACCEPTED_TOKENS[0]!;

describe("payout JSON", () => {
  const payout: MerchantPayout = {
    id: "po_a",
    sessionId: "cs_a",
    network: STELLAR_TESTNET,
    asset: TOKEN.asset,
    gross: 45_000_000n,
    fee: 450_000n,
    net: 44_550_000n,
    status: "pending",
    lastError: null,
    hasDestination: true,
    transactionHash: null,
    createdAt: new Date("2026-12-28T10:00:00Z"),
    confirmedAt: null,
  };
  const reasonOf = (changes: Partial<MerchantPayout>) => payoutJson({ ...payout, ...changes }).waiting?.reason;

  test("a payout whose turn has not come", () => {
    expect(payoutJson(payout)).toEqual({
      id: "po_a",
      session_id: "cs_a",
      network: "stellar:testnet",
      currency: "USDC",
      gross_amount: "4.50",
      fee_amount: "0.045",
      net_amount: "4.455",
      status: "pending",
      waiting: { reason: "queued", message: expect.any(String) },
      transaction_hash: null,
      created_at: "2026-12-28T10:00:00.000Z",
      confirmed_at: null,
    });
  });

  test("a payout that was sent and is not confirmed yet", () => {
    expect(payoutJson({ ...payout, status: "submitted", lastError: "an older error" })).toMatchObject({
      status: "submitted",
      waiting: { reason: "confirming" },
      transaction_hash: null,
    });
  });

  test("a confirmed payout waits for nothing and shows its transaction", () => {
    const confirmedAt = new Date("2026-12-28T10:01:00Z");
    expect(payoutJson({ ...payout, status: "confirmed", transactionHash: "abc", confirmedAt })).toMatchObject({
      status: "confirmed",
      waiting: null,
      transaction_hash: "abc",
      confirmed_at: "2026-12-28T10:01:00.000Z",
    });
  });

  test("a missing payout address is about now, not about the last attempt", () => {
    expect(reasonOf({ hasDestination: false })).toBe("payout_address_missing");
    expect(reasonOf({ hasDestination: true, lastError: "no payout destination on this network" })).toBe("retrying");
  });

  test("an internal error is never shown", () => {
    for (const lastError of [
      "CapiPay does not hold enough USDC to send this payout",
      '{"tx_failed":[{"op_inner":{"payment":"no_trust"}}]}',
      "connect ECONNREFUSED 10.0.0.5",
    ]) {
      const json = payoutJson({ ...payout, lastError });
      expect(json.waiting?.reason).toBe("retrying");
      expect(JSON.stringify(json)).not.toContain(lastError.slice(0, 20));
    }
  });

  // The errors come from the real channel, so a change in their text fails here instead of hiding the reason.
  const own = Keypair.random();
  const line = {
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: TESTNET_USDC.issuer,
    balance: "0.0000000",
    limit: "1000.0000000",
    is_authorized: true,
  };
  const account = (balances: Json[]) => Response.json({ sequence: "1", subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, balances });
  test.each([
    ["payout_address_not_found", ADDRESS, () => new Response("{}", { status: 404 })],
    ["payout_address_invalid", ADDRESS, () => new Response("{}", { status: 400 })],
    ["payout_address_invalid", own.publicKey(), () => account([line])],
    ["trustline_missing", ADDRESS, () => account([])],
    ["trustline_not_authorized", ADDRESS, () => account([{ ...line, is_authorized: false }])],
    ["trustline_limit", ADDRESS, () => account([{ ...line, limit: "1.0000000" }])],
  ])("the merchant can fix %s", async (reason, address, answer) => {
    const channel: PayoutChannel = createStellarPayouts({
      horizonUrl: "https://horizon.test",
      account: own.publicKey(),
      secret: own.secret(),
      fetch: async () => answer(),
    });
    const error = await channel.prepare({ id: "po_a", asset: TOKEN.asset, amount: payout.net, destination: { address, memo: null } }, null).then(
      () => null,
      (e: Error) => e,
    );
    expect(error).not.toBeNull();
    expect(reasonOf({ lastError: error!.message })).toBe(reason);
  });
});

describe.skipIf(!hasDatabase)("payouts API", () => {
  const { db, call, newAccount, newMerchant } = useApi();
  let op = 0;

  /** Pays a new session of the merchant and returns its ID. */
  async function pay(key: string): Promise<string> {
    const session = (await call("POST", "/v1/checkout_sessions", key, { amount: "10.00" })).body;
    op += 1;
    const payment = {
      network: STELLAR_TESTNET,
      operationId: `list-${op}`,
      transactionHash: "buyer-tx",
      successful: true,
      asset: TOKEN.asset,
      amount: 100_000_000n,
      reference: memoReference(BigInt(session.memo)),
      settledAt: new Date(),
    };
    await processPage(
      { network: STELLAR_TESTNET, payments: createPaymentRepository(db.sql()), accepted: ACCEPTED_TOKENS },
      { payments: [payment], nextCursor: "x", watermark: new Date(0) },
    );
    return session.id as string;
  }
  const list = async (key: string, query = "") => {
    const res = await call("GET", `/v1/payouts${query}`, key);
    expect(res.status).toBe(200);
    return res.body as { data: Json[]; has_more: boolean };
  };

  test("lists the payouts of the account, newest first, and reads one", async () => {
    const { api_key } = await newMerchant();
    expect(await list(api_key)).toEqual({ data: [], has_more: false });
    const first = await pay(api_key);
    const second = await pay(api_key);
    const { data, has_more } = await list(api_key);
    expect(data.map((p) => p.session_id)).toEqual([second, first]);
    expect(has_more).toBe(false);
    expect(data[0]).toMatchObject({
      gross_amount: "10.00",
      fee_amount: "0.10",
      net_amount: "9.90",
      status: "pending",
      waiting: { reason: "queued" },
    });
    const one = await call("GET", `/v1/payouts/${data[0]!.id}`, api_key);
    expect(one.status).toBe(200);
    expect(one.body).toEqual(data[0]!);
  });

  test("another account's payout does not exist", async () => {
    const mine = await newMerchant();
    const other = await newMerchant();
    await pay(other.api_key);
    const [theirs] = (await list(other.api_key)).data;
    expect((await list(mine.api_key)).data).toEqual([]);
    expect((await call("GET", `/v1/payouts/${theirs!.id}`, mine.api_key)).status).toBe(404);
    expect((await call("GET", `/v1/payouts?starting_after=${theirs!.id}`, mine.api_key)).status).toBe(400);
  });

  test("needs an API key, and refuses IDs and pages that cannot exist", async () => {
    const { api_key } = await newAccount();
    expect((await call("GET", "/v1/payouts")).status).toBe(401);
    expect((await call("GET", "/v1/payouts/po_a")).status).toBe(401);
    for (const id of ["po_missing", "%00"]) expect((await call("GET", `/v1/payouts/${id}`, api_key)).status).toBe(404);
    for (const query of ["limit=0", "limit=101", "limit=x", "limit=1.5", "limit=", "starting_after=po_missing", "starting_after=%00"]) {
      const res = await call("GET", `/v1/payouts?${query}`, api_key);
      expect([query, res.status, res.body.error?.code]).toEqual([query, 400, "invalid_request"]);
    }
  });

  test("shows the hash that paid, not the one of a failed attempt", async () => {
    const { api_key } = await newMerchant();
    await pay(api_key);
    const [{ id }] = (await list(api_key)).data as [Json];
    const payouts = createPayoutRepository(db.sql());
    const attempt = async (hash: string) => {
      const prepared = { transactionHash: hash, envelope: `envelope-${hash}`, validUntil: new Date(Date.now() + 60_000) };
      const order = { id, asset: TOKEN.asset, amount: 99_000_000n, destination: { address: ADDRESS, memo: null } };
      expect(await payouts.startAttempt(STELLAR_TESTNET, order, prepared)).toBe(true);
      return (await payouts.openAttempt(STELLAR_TESTNET))!;
    };
    const read = async () => (await call("GET", `/v1/payouts/${id}`, api_key)).body;

    const failed = await attempt("hash-failed");
    expect(await read()).toMatchObject({ status: "submitted", transaction_hash: null });
    await payouts.release(failed, "failed", '{"tx_failed":[]}', 0);
    expect(await read()).toMatchObject({ status: "pending", transaction_hash: null, waiting: { reason: "retrying" } });
    await payouts.confirm(await attempt("hash-paid"));
    const paid = await read();
    expect(paid).toMatchObject({ status: "confirmed", transaction_hash: "hash-paid", waiting: null, confirmed_at: expect.any(String) });
    expect((await list(api_key)).data).toEqual([paid]);
  });

  test("pages neither repeat nor skip payouts, also with equal times and new payouts in between", async () => {
    const { account, api_key } = await newMerchant();
    for (let i = 0; i < 5; i++) await pay(api_key);
    // Three share one instant and another is a microsecond away, which a JavaScript date cannot tell apart.
    const ids = (await db.sql()`select id from payouts where account_id = ${account.id} order by id`).map((r) => r.id as string);
    await db.sql()`update payouts set created_at = '2026-01-01T00:00:00.000500Z' where id in ${db.sql()(ids.slice(0, 3))}`;
    await db.sql()`update payouts set created_at = '2026-01-01T00:00:00.000501Z' where id = ${ids[3]!}`;
    const expected = (await list(api_key)).data.map((p) => p.id);

    const seen: string[] = [];
    let page = await list(api_key, "?limit=2");
    for (;;) {
      seen.push(...page.data.map((p) => p.id as string));
      if (!page.has_more) break;
      await pay(api_key);
      page = await list(api_key, `?limit=2&starting_after=${seen.at(-1)}`);
    }
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(5);
  });
});
