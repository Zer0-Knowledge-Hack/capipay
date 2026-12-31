import { describe, expect, test } from "bun:test";
import { MuxedAccount } from "@stellar/stellar-sdk/base";
import { HorizonError, createHorizonSource } from "../src/horizon";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "../src/networks";
import { processPage } from "../src/payment-processing";
import { createPaymentRepository } from "../src/payment-repository";
import { useApi } from "./api";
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

const NEWEST = BigInt(LEDGER.sequence);
/** Ledgers before this one are gone, as on a Horizon that keeps only part of the history. */
const ELDEST = NEWEST - 10_000n;
/** The newest ledger closed this many seconds after 03:00, and one closes every second. */
const NEWEST_AT = 711;
/** `n` seconds after 03:00. */
const at = (n: number) => new Date(Date.parse("2026-12-20T03:00:00Z") + n * 1000);
/** The ledger that closed at `at(n)`. */
const ledgerAt = (n: number) => NEWEST - BigInt(NEWEST_AT - n);
/** Payment `n`, in the ledger that closed at `at(n)`. */
const numbered = (n: number) => payment(String(n), { paging_token: ((ledgerAt(n) << 32n) + 1n).toString(), created_at: at(n).toISOString() });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => numbered(from + i));

/** A fake that pages like Horizon and answers for single ledgers. `broken` is the status of every one of those. */
function pagingHorizon(records: Array<ReturnType<typeof payment>>, broken?: number) {
  const paths: string[] = [];
  const fetcher = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    const respond = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    if (url.pathname === "/ledgers") return respond({ _embedded: { records: [LEDGER] } });
    if (url.pathname.startsWith("/ledgers/")) {
      const sequence = BigInt(url.pathname.slice("/ledgers/".length));
      if (broken !== undefined) return new Response("no", { status: broken });
      if (sequence < ELDEST) return new Response("before history", { status: 410 });
      const closed = at(NEWEST_AT - Number(NEWEST - sequence)).toISOString();
      return respond({ paging_token: (sequence << 32n).toString(), closed_at: closed });
    }
    const after = BigInt(url.searchParams.get("cursor")!);
    const limit = Number(url.searchParams.get("limit"));
    return respond({ _embedded: { records: records.filter((r) => BigInt(r.paging_token) > after).slice(0, limit) } });
  };
  return { paths, source: createHorizonSource({ network: "stellar:testnet", horizonUrl: HORIZON, account: RECEIVING, fetch: fetcher }) };
}

describe("Horizon cursor recovery", () => {
  const ids = (page: { payments: Array<{ operationId: string }> }) => page.payments.map((p) => p.operationId);

  test("with no cursor and a watermark, reads every payment from the watermark on", async () => {
    const page = await pagingHorizon(range(1, 5)).source.fetchPayments(null, 200, at(3));
    expect(ids(page)).toEqual(["3", "4", "5"]);
    expect(page.nextCursor).toBe(numbered(5).paging_token);
  });

  test("asks for few ledgers, however many payments came after the watermark", async () => {
    const { paths, source } = pagingHorizon(range(1, 700));
    const page = await source.fetchPayments(null, 200, at(10));
    expect(page.payments[0]?.operationId).toBe("10");
    // One binary search over the ledgers and one page: no walk through the payments.
    expect(paths.length).toBeLessThanOrEqual(26);
    expect(paths.filter((p) => p.endsWith("/payments"))).toHaveLength(1);
  });

  test("reads the whole history when the watermark is older than what Horizon keeps", async () => {
    const page = await pagingHorizon(range(5, 6)).source.fetchPayments(null, 200, at(-100_000));
    expect(ids(page)).toEqual(["5", "6"]);
  });

  test("a failed ledger lookup is an error, never a guess", async () => {
    for (const status of [404, 500]) {
      const { paths, source } = pagingHorizon(range(1, 5), status);
      await expect(source.fetchPayments(null, 200, at(3))).rejects.toBeInstanceOf(HorizonError);
      expect(paths.filter((p) => p.endsWith("/payments"))).toEqual([]);
    }
  });

  const failure = async (ledgersAhead: bigint) => {
    const cursor = ((NEWEST + ledgersAhead) << 32n).toString();
    return String(
      await pagingHorizon([])
        .source.fetchPayments(cursor, 200)
        .catch((e: unknown) => e),
    );
  };

  test("a cursor a few ledgers ahead is an error that says to wait", async () => {
    expect(await failure(1n)).toContain("behind");
    expect(await failure(12n)).not.toContain("move the cursor");
  });

  test("a cursor far ahead is an error that says to move it back", async () => {
    expect(await failure(13n)).toContain("move the cursor back");
  });

  test("a cursor inside the newest ledger is not ahead of it", async () => {
    const inside = ((NEWEST << 32n) + 1n).toString();
    expect((await pagingHorizon([]).source.fetchPayments(inside, 200)).nextCursor).toBe(inside);
  });
});

describe.skipIf(!hasDatabase)("reading the same payments twice", () => {
  const { db, call, newMerchant } = useApi();

  test("records nothing twice", async () => {
    const { api_key } = await newMerchant();
    const session = (await call("POST", "/v1/checkout_sessions", api_key, { amount: "18.00" })).body;
    const { source } = pagingHorizon([payment("1", { created_at: new Date().toISOString(), transaction: tx("id", session.memo) })]);
    const deps = { network: STELLAR_TESTNET, payments: createPaymentRepository(db.sql()), accepted: ACCEPTED_TOKENS };
    const ledger = async () => [...(await db.sql()`select account, amount::text from ledger_entries order by account, amount`)];
    expect(await processPage(deps, await source.fetchPayments("0", 200))).toMatchObject({ applied: 1 });
    const before = await ledger();
    expect(before.length).toBeGreaterThan(0);
    expect(await processPage(deps, await source.fetchPayments("0", 200))).toMatchObject({ applied: 0, duplicates: 1 });
    expect(await ledger()).toEqual(before);
  });

  test("the stored watermark can be read back", async () => {
    const payments = createPaymentRepository(db.sql());
    expect(await payments.readWatermark("stellar:other")).toBeNull();
    await payments.expireSessions("stellar:other", at(7));
    expect(await payments.readWatermark("stellar:other")).toEqual(at(7));
  });
});

describe("Horizon payment source", () => {
  test("starts from the newest ledger when there is no cursor, never from 'now'", async () => {
    const { urls, source } = fakeHorizon([]);
    const page = await source.fetchPayments(null, 200);
    expect(urls[0]).toBe(`${HORIZON}/ledgers?order=desc&limit=1`);
    expect(urls[1]).toBe(`${HORIZON}/accounts/${RECEIVING}/payments?cursor=${LEDGER.paging_token}&order=asc&limit=200&join=transactions`);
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

  test("a payment to a muxed address is matched by its ID, which counts over any memo", async () => {
    const { source } = fakeHorizon([
      payment("1", { to_muxed: "M...", to_muxed_id: "77", transaction: tx("none") }),
      payment("2", { to_muxed: "M...", to_muxed_id: "77", transaction: tx("id", "42") }),
      payment("3", { to_muxed: "M...", to_muxed_id: "77", transaction: tx("text", "thanks") }),
      // The largest uint64: above every memo CapiPay gives, and it must not lose precision.
      payment("4", { to_muxed: "M...", to_muxed_id: "18446744073709551615", transaction: tx("none") }),
    ]);
    const { payments } = await source.fetchPayments("0", 200);
    expect(payments.map((p) => p.reference)).toEqual([
      { type: "memo_id", value: "77" },
      { type: "memo_id", value: "77" },
      { type: "memo_id", value: "77" },
      { type: "memo_id", value: "18446744073709551615" },
    ]);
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
    const merge = {
      ...payment("9", { transaction: tx("none") }),
      type: "account_merge",
      account: PAYER,
      into: RECEIVING,
      into_muxed: "M...",
      into_muxed_id: "77",
    };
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
    expect(credited).toMatchObject({
      operationId: "9",
      asset: "native",
      amount: 35_000_000n,
      reference: { type: "memo_id", value: "77" },
    });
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

describe.skipIf(!hasDatabase)("a payment to the muxed address of a session", () => {
  const { db, call, newMerchant } = useApi();

  /** As Horizon reports it: the account and the ID apart, and no memo. */
  async function pay(operationId: string, muxedId: string) {
    const { source } = fakeHorizon([
      payment(operationId, { created_at: new Date().toISOString(), to_muxed: "M...", to_muxed_id: muxedId, transaction: tx("none") }),
    ]);
    const page = await source.fetchPayments("0", 200);
    return processPage({ network: STELLAR_TESTNET, payments: createPaymentRepository(db.sql()), accepted: ACCEPTED_TOKENS }, page);
  }

  test("pays the session", async () => {
    const { api_key } = await newMerchant();
    const { id } = (await call("POST", "/v1/checkout_sessions", api_key, { amount: "18.00" })).body;
    const { instructions } = (await call("GET", `/v1/public/checkout_sessions/${id}`)).body;
    const to = MuxedAccount.fromAddress(instructions.muxed_destination, "0");
    expect(to.baseAccount().accountId()).toBe(RECEIVING);
    expect(await pay("1", to.id())).toMatchObject({ applied: 1, unallocated: 0 });
    expect((await call("GET", `/v1/checkout_sessions/${id}`, api_key)).body).toMatchObject({ status: "paid", paid_total: "18.00" });
  });

  test("is unallocated when the ID belongs to no session", async () => {
    expect(await pay("2", "77")).toMatchObject({ applied: 0, unallocated: 1 });
    const [row] = await db.sql()`select unallocated_reason, reference_type, reference_value from payments where operation_id = '2'`;
    expect(row).toEqual({ unallocated_reason: "unknown_reference", reference_type: "memo_id", reference_value: "77" });
  });
});
