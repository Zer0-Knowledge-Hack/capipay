import { describe, expect, test } from "bun:test";
import { MAX_MEMO_ID, memoReference, reconcile, type IncomingPayment, type NetworkId, type PaymentPage, type SessionSnapshot } from "@capipay/domain";
import { createPaymentRepository } from "../src/payment-repository";
import { processPage } from "../src/payment-processing";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "../src/networks";
import { useApi, type Json } from "./api";
import { hasDatabase } from "./db";

let op = 1000;

function incoming(memo: bigint | null, amount: string, at: Date, fields: Partial<IncomingPayment> = {}): IncomingPayment {
  op += 1;
  const [whole, frac = ""] = amount.split(".");
  return {
    network: STELLAR_TESTNET,
    operationId: String(op),
    transactionHash: `tx${op}`,
    successful: true,
    asset: ACCEPTED_TOKENS[0]!.asset,
    amount: BigInt(whole!) * 10_000_000n + BigInt(frac.padEnd(7, "0")),
    reference: memo === null ? null : memoReference(memo),
    settledAt: at,
    ...fields,
  };
}

const page = (payments: IncomingPayment[], watermark = new Date()): PaymentPage => ({ payments, nextCursor: "x", watermark });

describe.skipIf(!hasDatabase)("payment processing", () => {
  const { db, call, newMerchant } = useApi();
  const process = (p: PaymentPage, network: NetworkId = STELLAR_TESTNET) =>
    processPage({ network, payments: createPaymentRepository(db.sql()), accepted: ACCEPTED_TOKENS }, p);

  async function session(amount = "10.00", open = true) {
    const { api_key } = await newMerchant();
    const s = (await call("POST", "/v1/checkout_sessions", api_key, { amount })).body;
    if (open) await call("GET", `/v1/public/checkout_sessions/${s.id}`); // instructions served: pending
    const read = async () => (await call("GET", `/v1/checkout_sessions/${s.id}`, api_key)).body;
    const timeline = async () =>
      (await call("GET", `/v1/checkout_sessions/${s.id}/events`, api_key)).body.data.map((e: Json) => e.to_status);
    return { id: s.id as string, memo: BigInt(s.memo), expiresAt: new Date(s.expires_at), read, timeline };
  }

  const before = (s: { expiresAt: Date }) => new Date(s.expiresAt.getTime() - 60_000);
  const after = (s: { expiresAt: Date }) => new Date(s.expiresAt.getTime() + 60_000);

  test("an exact payment marks a pending session paid and links the payment", async () => {
    const s = await session();
    const result = await process(page([incoming(s.memo, "10.00", before(s))], before(s)));
    expect(result).toMatchObject({ applied: 1, unallocated: 0, duplicates: 0, expired: 0 });
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "10.00", overpaid_amount: "0.00" });
    expect(await s.timeline()).toEqual(["created", "pending", "paid"]);
    const [row] = await db.sql()`select session_id, amount::text, unallocated_reason from payments where session_id = ${s.id}`;
    expect(row).toEqual({ session_id: s.id, amount: "100000000", unallocated_reason: null });
  });

  test("a payment to a session still in created passes through pending", async () => {
    const s = await session("10.00", false);
    await process(page([incoming(s.memo, "10.00", before(s))], before(s)));
    expect(await s.timeline()).toEqual(["created", "pending", "paid"]);
  });

  test("a short payment is partially_paid, and a top-up with the same memo pays it", async () => {
    const s = await session();
    await process(page([incoming(s.memo, "4.00", before(s))], before(s)));
    expect(await s.read()).toMatchObject({ status: "partially_paid", paid_total: "4.00" });
    await process(page([incoming(s.memo, "6.00", before(s))], before(s)));
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "10.00" });
    expect(await s.timeline()).toEqual(["created", "pending", "partially_paid", "paid"]);
  });

  test("an overpayment is paid with the excess recorded; a later duplicate adds to the excess only", async () => {
    const s = await session();
    await process(page([incoming(s.memo, "12.50", before(s))], before(s)));
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "12.50", overpaid_amount: "2.50" });
    await process(page([incoming(s.memo, "1.00", before(s))], before(s)));
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "13.50", overpaid_amount: "3.50" });
    expect(await s.timeline()).toEqual(["created", "pending", "paid"]);
  });

  test("a payment whose ledger closed after expiry goes through expired and late_payment", async () => {
    const s = await session();
    await process(page([incoming(s.memo, "10.00", after(s))], after(s)));
    expect((await s.read()).status).toBe("paid");
    expect(await s.timeline()).toEqual(["created", "pending", "expired", "late_payment", "paid"]);
  });

  test("a payment whose ledger closed before expiry is never late, even processed long after", async () => {
    const s = await session();
    // The watcher reads it after expiry: the watermark is past expires_at, but the page is reconciled before the sweep.
    const result = await process(page([incoming(s.memo, "10.00", before(s))], after(s)));
    expect(result.expired).toBe(0);
    expect(await s.timeline()).toEqual(["created", "pending", "paid"]);
  });

  test("a short late payment stays in late_payment and later payments add up", async () => {
    const s = await session();
    await process(page([], after(s)));
    expect((await s.read()).status).toBe("expired");
    await process(page([incoming(s.memo, "3.00", after(s))], after(s)));
    expect((await s.read()).status).toBe("late_payment");
    await process(page([incoming(s.memo, "7.00", after(s))], after(s)));
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "10.00" });
  });

  test("unmatched funds are recorded as unallocated with their reason", async () => {
    const at = new Date();
    const unknown = incoming(987654321n, "5.00", at);
    const noMemo = incoming(null, "5.00", at);
    const text = incoming(null, "5.00", at, { reference: { type: "memo_text", value: "12345" } });
    const dust = incoming(null, "0.09", at);
    const xlm = incoming(null, "5.00", at, { asset: "native" });
    const other = incoming(null, "5.00", at, { asset: "USDC:GOTHER" });
    const result = await process(page([unknown, noMemo, text, dust, xlm, other], new Date(0)));
    expect(result).toMatchObject({ applied: 0, unallocated: 6 });
    const rows = await db.sql()`
      select operation_id as op, unallocated_reason as reason from payments
      where operation_id = any(${[unknown, noMemo, text, dust, xlm, other].map((p) => p.operationId)})
      order by operation_id
    `;
    expect(rows.map((r) => r.reason)).toEqual(["unknown_reference", "unknown_reference", "unknown_reference", "dust", "wrong_asset", "wrong_asset"]);
  });

  test("a memo outside 1..2^63-1 is unallocated as unknown_reference and does not fail the page", async () => {
    const s = await session();
    const huge = incoming(MAX_MEMO_ID + 1n, "5.00", before(s));
    const zero = incoming(0n, "5.00", before(s));
    const max = incoming(MAX_MEMO_ID, "5.00", before(s));
    const real = incoming(s.memo, "10.00", before(s));
    const result = await process(page([huge, zero, max, real], before(s)));
    expect(result).toMatchObject({ applied: 1, unallocated: 3, duplicates: 0 });
    const rows = await db.sql()`
      select operation_id as op, reference_value as memo, unallocated_reason as reason, session_id from payments
      where operation_id = any(${[huge, zero, max].map((p) => p.operationId)}) order by operation_id
    `;
    expect([...rows]).toEqual([
      { op: huge.operationId, memo: (MAX_MEMO_ID + 1n).toString(), reason: "unknown_reference", session_id: null },
      { op: zero.operationId, memo: "0", reason: "unknown_reference", session_id: null },
      { op: max.operationId, memo: MAX_MEMO_ID.toString(), reason: "unknown_reference", session_id: null },
    ]);
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "10.00" });
  });

  test("two concurrent calls with the same operation id apply it once and report one duplicate", async () => {
    const s = await session();
    const payment = incoming(s.memo, "10.00", before(s));
    const repo = createPaymentRepository(db.sql());
    const decide = (snapshot: SessionSnapshot | null) => reconcile({ payment, session: snapshot, accepted: ACCEPTED_TOKENS });
    const outcomes = await Promise.all([repo.recordPayment(payment, decide), repo.recordPayment(payment, decide)]);
    expect([...outcomes].sort()).toEqual(["applied", "duplicate"]);
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "10.00", overpaid_amount: "0.00" });
    expect(await s.timeline()).toEqual(["created", "pending", "paid"]);
    expect(await db.sql()`select 1 from payments where operation_id = ${payment.operationId}`).toHaveLength(1);
  });

  test("two different payments to one session at once are both counted", async () => {
    const s = await session();
    const sql = db.sql();
    // Both hold a lock on `payments` from their first query, and each must be waiting for another one.
    const bothWait = async () => {
      const [row] = await sql`
        select count(distinct pid)::int as n from pg_locks
        where not granted and pid in (select pid from pg_locks where relation = 'payments'::regclass)
      `;
      return row?.n === 2;
    };
    let results: Promise<unknown[]> | undefined;
    // No payment can be stored until this ends, so neither can finish before the other has started.
    await sql.begin(async (tx) => {
      await tx`lock table payments in exclusive mode`;
      results = Promise.all(["6.00", "7.00"].map((amount) => process(page([incoming(s.memo, amount, before(s))], new Date(0)))));
      for (let i = 0; !(await bothWait()); i++) {
        if (i === 100) throw new Error("The two payments never ran at the same time");
        await Bun.sleep(20);
      }
    });
    expect(await results).toMatchObject([{ applied: 1 }, { applied: 1 }]);
    expect(await s.read()).toMatchObject({ status: "paid", paid_total: "13.00", overpaid_amount: "3.00" });
    expect(await s.timeline()).toEqual(["created", "pending", "partially_paid", "paid"]);
  });

  test("the same operation ID on another network is a different payment", async () => {
    const s = await session();
    const first = incoming(null, "5.00", before(s));
    const elsewhere = { ...first, network: "stellar:pubnet" } as const;
    expect(await process(page([first, elsewhere], new Date(0)))).toMatchObject({ unallocated: 2, duplicates: 0 });
    expect(await process(page([first, elsewhere], new Date(0)))).toMatchObject({ unallocated: 0, duplicates: 2 });
  });

  test("a reference only matches on its own network", async () => {
    const s = await session();
    const elsewhere = incoming(s.memo, "10.00", before(s), { network: "stellar:pubnet" });
    expect(await process(page([elsewhere], new Date(0)))).toMatchObject({ applied: 0, unallocated: 1 });
    expect(await s.read()).toMatchObject({ status: "pending", paid_total: "0.00" });
  });

  test("a failed transaction is ignored and not stored", async () => {
    const s = await session();
    const failed = incoming(s.memo, "10.00", before(s), { successful: false });
    expect(await process(page([failed], new Date(0)))).toMatchObject({ ignored: 1, applied: 0 });
    expect((await s.read()).status).toBe("pending");
    expect(await db.sql()`select 1 from payments where operation_id = ${failed.operationId}`).toHaveLength(0);
  });

  test("processing the same page twice changes nothing", async () => {
    const s = await session();
    const p = page([incoming(s.memo, "4.00", before(s)), incoming(null, "5.00", before(s))], new Date(0));
    await process(p);
    const snapshot = { session: await s.read(), events: await s.timeline() };
    const again = await process(p);
    expect(again).toMatchObject({ applied: 0, unallocated: 0, duplicates: 2 });
    expect({ session: await s.read(), events: await s.timeline() }).toEqual(snapshot);
  });

  test("a session payable on two networks expires only once both were read past its expiry", async () => {
    const OTHER = "eip155:84532";
    const s = await session();
    const justBefore = new Date(s.expiresAt.getTime() - 1);
    await db.sql()`insert into session_references (session_id, network, type, value) values (${s.id}, ${OTHER}, 'address', ${s.id})`;

    await process(page([], after(s)));
    expect((await s.read()).status).toBe("pending"); // the other network was never read
    await process(page([], justBefore), OTHER);
    await process(page([], after(s)));
    expect((await s.read()).status).toBe("pending"); // read, but not up to the expiry
    await process(page([], s.expiresAt), OTHER);
    expect((await s.read()).status).toBe("expired");
    expect(await s.timeline()).toEqual(["created", "pending", "expired"]);
  });

  test("a network never expires a session that cannot be paid on it", async () => {
    const s = await session();
    expect((await process(page([], after(s)), "eip155:1")).expired).toBe(0);
    expect((await s.read()).status).toBe("pending");
  });

  test("a watermark never moves back", async () => {
    const network = "eip155:10";
    const [early, late] = [new Date("2026-12-24T10:00:00Z"), new Date("2026-12-24T11:00:00Z")];
    await process(page([], late), network);
    await process(page([], early), network);
    const [row] = await db.sql()`select watermark from network_watermarks where network = ${network}`;
    expect(row?.watermark).toEqual(late);
  });

  test("the sweep expires open sessions at or before the watermark and nothing else", async () => {
    const due = await session();
    const created = await session("10.00", false);
    const later = await session();
    const paid = await session();
    await process(page([incoming(paid.memo, "10.00", before(paid))], new Date(0)));
    await db.sql()`update checkout_sessions set expires_at = now() + interval '1 day' where id = ${later.id}`;

    const result = await process(page([], due.expiresAt));
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect((await due.read()).status).toBe("expired");
    expect(await due.timeline()).toEqual(["created", "pending", "expired"]);
    expect((await created.read()).status).toBe(created.expiresAt <= due.expiresAt ? "expired" : "created");
    expect((await later.read()).status).toBe("pending");
    expect((await paid.read()).status).toBe("paid");
  });
});
