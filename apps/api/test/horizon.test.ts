import { describe, expect, test } from "bun:test";
import { HorizonError, createHorizonSource } from "../src/horizon";
import { createPaymentRepository } from "../src/payment-repository";
import { hasDatabase, useTestDatabase } from "./db";
import { RECEIVING } from "./fakes";

const HORIZON = "https://horizon.test";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PAYER = "GD5YKJTAOQXJSHBSQUUGGKIAHGWZNH7S6FNGPJVB7TLM3AYD4XQ42Z2N";

const LEDGER = { sequence: 6342531, paging_token: "27240963218866176", closed_at: "2026-12-20T03:11:51Z" };

const tx = (memo_type: string, memo?: string, successful = true) => ({ memo_type, ...(memo === undefined ? {} : { memo }), successful });

/** A record shaped like Horizon's `/accounts/{id}/payments?join=transactions` (testnet, Dec 2026). */
function payment(id: string, fields: Record<string, unknown>) {
  return {
    id,
    paging_token: id,
    transaction_successful: true,
    type: "payment",
    created_at: "2026-12-20T03:10:00Z",
    transaction_hash: `hash-${id}`,
    asset_type: "credit_alphanum4",
    asset_code: "USDC",
    asset_issuer: USDC_ISSUER,
    from: PAYER,
    to: RECEIVING,
    amount: "18.0000000",
    transaction: tx("id", "42"),
    ...fields,
  };
}

function fakeHorizon(records: unknown[], extra: Record<string, unknown> = {}) {
  const urls: string[] = [];
  const fetcher = async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const respond = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    if (url.startsWith(`${HORIZON}/ledgers?`)) return respond({ _embedded: { records: [LEDGER] } });
    if (url.startsWith(`${HORIZON}/accounts/${RECEIVING}/payments?`)) return respond({ _embedded: { records } });
    if (url in extra) return respond(extra[url]);
    return new Response("not found", { status: 404 });
  };
  return { urls, source: createHorizonSource({ network: "stellar:testnet", horizonUrl: HORIZON, account: RECEIVING, fetch: fetcher }) };
}

describe("Horizon payment source", () => {
  test("starts from the newest ledger when there is no cursor, never from 'now'", async () => {
    const { urls, source } = fakeHorizon([]);
    const page = await source.fetchPayments(null, 200);
    expect(urls[0]).toBe(`${HORIZON}/ledgers?order=desc&limit=1`);
    expect(urls[1]).toBe(
      `${HORIZON}/accounts/${RECEIVING}/payments?cursor=${LEDGER.paging_token}&order=asc&limit=200&join=transactions`,
    );
    expect(page).toEqual({ payments: [], rawCount: 0, nextCursor: LEDGER.paging_token, watermark: new Date(LEDGER.closed_at) });
  });

  test("maps an incoming USDC payment with a MEMO_ID", async () => {
    const { source } = fakeHorizon([payment("100", {})]);
    const page = await source.fetchPayments("99", 200);
    expect(page.payments).toEqual([
      {
        network: "stellar:testnet",
        operationId: "100",
        transactionHash: "hash-100",
        successful: true,
        asset: `USDC:${USDC_ISSUER}`,
        amount: 180_000_000n,
        reference: { type: "memo_id", value: "42" },
        settledAt: new Date("2026-12-20T03:10:00Z"),
      },
    ]);
    expect(page.nextCursor).toBe("100");
  });

  test("maps text, hash and missing memos, native assets and failed transactions", async () => {
    const { source } = fakeHorizon([
      payment("1", { transaction: tx("text", "internal") }),
      payment("2", { transaction: tx("hash", "q83v") }),
      payment("3", { transaction: tx("none") }),
      payment("4", { asset_type: "native", asset_code: undefined, asset_issuer: undefined, amount: "5.0000000" }),
      payment("5", { transaction_successful: false, transaction: tx("id", "42", false) }),
    ]);
    const [text, hash, none, native, failed] = (await source.fetchPayments("0", 200)).payments;
    expect(text?.reference).toEqual({ type: "memo_text", value: "internal" });
    expect(hash?.reference).toEqual({ type: "memo_hash", value: "q83v" });
    expect(none?.reference).toBeNull();
    expect(native?.asset).toBe("native");
    expect(native?.amount).toBe(50_000_000n);
    expect(failed?.successful).toBe(false);
  });

  test("keeps path payments into the account and skips outgoing operations", async () => {
    const { source } = fakeHorizon([
      payment("1", { type: "path_payment_strict_receive" }),
      payment("2", { type: "path_payment_strict_send" }),
      payment("3", { from: RECEIVING, to: PAYER }),
      payment("4", { type: "invoke_host_function" }),
    ]);
    const page = await source.fetchPayments("0", 200);
    expect(page.payments.map((p) => p.operationId)).toEqual(["1", "2"]);
    expect(page.nextCursor).toBe("4");
    expect(page.rawCount).toBe(4);
  });

  test("reads create_account as native XLM into the account", async () => {
    const { source } = fakeHorizon([
      { ...payment("7", {}), type: "create_account", account: RECEIVING, funder: PAYER, starting_balance: "10000.0000000" },
      { ...payment("8", {}), type: "create_account", account: PAYER, funder: RECEIVING, starting_balance: "1.0000000" },
    ]);
    const page = await source.fetchPayments("0", 200);
    expect(page.payments).toHaveLength(1);
    expect(page.payments[0]).toMatchObject({ operationId: "7", asset: "native", amount: 100_000_000_000n });
  });

  test("reads an account merge into the account, with the amount from its effects", async () => {
    const merge = { ...payment("9", {}), type: "account_merge", account: PAYER, into: RECEIVING };
    const effects = {
      _embedded: {
        records: [
          { type: "account_debited", account: PAYER, amount: "3.5000000" },
          { type: "account_credited", account: RECEIVING, amount: "3.5000000" },
        ],
      },
    };
    const { source } = fakeHorizon([merge], { [`${HORIZON}/operations/9/effects?limit=50`]: effects });
    const [credited] = (await source.fetchPayments("0", 200)).payments;
    expect(credited).toMatchObject({ operationId: "9", asset: "native", amount: 35_000_000n });
  });

  test("a full page sets the watermark to its last payment, not the newest ledger", async () => {
    const { source } = fakeHorizon([payment("1", { created_at: "2026-12-20T03:00:00Z" }), payment("2", { created_at: "2026-12-20T03:05:00Z" })]);
    const page = await source.fetchPayments("0", 2);
    expect(page.watermark).toEqual(new Date("2026-12-20T03:05:00Z"));
  });

  test("throws a HorizonError with the status and Retry-After on 429", async () => {
    const source = createHorizonSource({
      network: "stellar:testnet",
      horizonUrl: HORIZON,
      account: RECEIVING,
      fetch: async () => new Response("slow down", { status: 429, headers: { "retry-after": "7" } }),
    });
    const error = await source.fetchPayments(null, 200).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HorizonError);
    expect(error).toMatchObject({ status: 429, retryAfterSeconds: 7 });
  });

  test("throws a HorizonError, not a ZodError, on a response that is not the expected shape", async () => {
    const source = createHorizonSource({
      network: "stellar:testnet",
      horizonUrl: HORIZON,
      account: RECEIVING,
      fetch: async () => Response.json({ unexpected: true }),
    });
    const error = await source.fetchPayments("0", 200).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HorizonError);
    expect(error).toMatchObject({ status: 200, retryAfterSeconds: null });
    expect((error as HorizonError).message).toContain("/ledgers?order=desc&limit=1");
    expect((error as HorizonError).message).toContain("_embedded");
  });

  test("throws a HorizonError on a body that is not JSON", async () => {
    const source = createHorizonSource({
      network: "stellar:testnet",
      horizonUrl: HORIZON,
      account: RECEIVING,
      fetch: async () => new Response("<html>bad gateway</html>", { status: 200 }),
    });
    const error = await source.fetchPayments("0", 200).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HorizonError);
    expect(error).toMatchObject({ status: 200, retryAfterSeconds: null });
  });
});

describe.skipIf(!hasDatabase)("a hostile text memo", () => {
  const db = useTestDatabase();

  test("with a NUL character is stored instead of failing the page forever", async () => {
    const { source } = fakeHorizon([payment("1", { transaction: tx("text", "a\u0000b") })]);
    const [incoming] = (await source.fetchPayments("0", 200)).payments;
    const outcome = await createPaymentRepository(db.sql()).recordPayment(incoming!, () => ({ kind: "unallocated", reason: "unknown_reference" }));
    expect(outcome).toBe("unallocated");
    const [row] = await db.sql()`select reference_type, reference_value from payments where operation_id = '1'`;
    expect(row).toEqual({ reference_type: "memo_text", reference_value: "a\ufffdb" });
  });
});
