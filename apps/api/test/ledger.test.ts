import { describe, expect, test } from "bun:test";
import { memoReference, type IncomingPayment, type NetworkId } from "@capipay/domain";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "../src/networks";
import { processPage } from "../src/payment-processing";
import { createPaymentRepository } from "../src/payment-repository";
import { loadMigrations, migrate } from "../scripts/migrations";
import { useApi } from "./api";
import { hasDatabase, useTestDatabase } from "./db";

const USDC = ACCEPTED_TOKENS[0]!.asset;
const usdc = (cents: number) => BigInt(cents) * 100_000n;
let op = 0;

describe.skipIf(!hasDatabase)("ledger", () => {
  const { db, call, newMerchant } = useApi();

  async function session(amount = "10.00") {
    const { account, api_key } = await newMerchant();
    const s = (await call("POST", "/v1/checkout_sessions", api_key, { amount })).body;
    const pay = (amount: bigint, over: Partial<IncomingPayment> = {}) => {
      op += 1;
      const payment: IncomingPayment = {
        network: STELLAR_TESTNET,
        operationId: `ledger-${op}`,
        transactionHash: `tx${op}`,
        successful: true,
        asset: USDC,
        amount,
        reference: memoReference(BigInt(s.memo)),
        settledAt: new Date(),
        ...over,
      };
      const repeat = () =>
        processPage(
          { network: STELLAR_TESTNET, payments: createPaymentRepository(db.sql()), accepted: ACCEPTED_TOKENS },
          { payments: [payment], nextCursor: "x", watermark: new Date(0) },
        );
      return repeat().then((result) => ({ result, repeat }));
    };
    const balance = async (account: string, owner: string) => {
      const [row] =
        await db.sql()`select coalesce(-sum(amount), 0)::text as owed from ledger_entries where account = ${account} and owner_id = ${owner}`;
      return BigInt(row!.owed);
    };
    const payouts = async () => [
      ...(await db.sql()`select network, asset, gross::text, fee::text, net::text, status from payouts where session_id = ${s.id}`),
    ];
    const failures = async () => [...(await db.sql()`select reason from settlement_failures where session_id = ${s.id}`)];
    return { id: s.id as string, accountId: account.id as string, pay, balance, payouts, failures };
  }

  const payout = (gross: number, fee: number) => ({
    network: STELLAR_TESTNET as string,
    asset: USDC,
    gross: usdc(gross).toString(),
    fee: usdc(fee).toString(),
    net: usdc(gross - fee).toString(),
    status: "pending",
  });

  test("an exact payment settles the session and creates one payout for the net amount", async () => {
    const s = await session();
    await s.pay(usdc(1000));
    expect(await s.payouts()).toEqual([payout(1000, 10)]);
    expect(await s.failures()).toEqual([]);
    expect(await s.balance("merchant_payable", s.accountId)).toBe(usdc(990));
    expect(await s.balance("session_held", s.id)).toBe(0n);
  });

  test("a short payment is held and creates no payout until the top-up", async () => {
    const s = await session();
    await s.pay(usdc(400));
    expect(await s.payouts()).toEqual([]);
    expect(await s.balance("session_held", s.id)).toBe(usdc(400));
    await s.pay(usdc(600));
    expect(await s.payouts()).toEqual([payout(1000, 10)]);
  });

  test("the excess and later duplicates stay held and never change the payout", async () => {
    const s = await session();
    await s.pay(usdc(1250));
    await s.pay(usdc(100));
    expect(await s.payouts()).toEqual([payout(1000, 10)]);
    expect(await s.balance("session_held", s.id)).toBe(usdc(350));
  });

  test("an excess under 0.10 USDC is paid out with the session, and a small payment after it stays held", async () => {
    const s = await session();
    await s.pay(usdc(1009));
    const net = usdc(999).toString();
    expect(await s.payouts()).toEqual([{ ...payout(1009, 10), net }]);
    expect(await s.balance("merchant_payable", s.accountId)).toBe(usdc(999));
    expect(await s.balance("session_held", s.id)).toBe(0n);
    await s.pay(usdc(5));
    expect(await s.payouts()).toEqual([{ ...payout(1009, 10), net }]);
    expect(await s.balance("session_held", s.id)).toBe(usdc(5));
  });

  test("a late payment that completes a session creates one payout for the net amount", async () => {
    const s = await session();
    const { repeat } = await s.pay(usdc(1000), { settledAt: new Date(Date.now() + 3600 * 1000) });
    await repeat();
    const events = await db.sql()`select to_status from session_events where session_id = ${s.id} order by id`;
    expect(events.map((e) => e.to_status)).toEqual(["created", "expired", "late_payment", "paid"]);
    expect(await s.payouts()).toEqual([payout(1000, 10)]);
    expect(await s.balance("merchant_payable", s.accountId)).toBe(usdc(990));
    expect(await s.balance("session_held", s.id)).toBe(0n);
  });

  test("a payment more than 24 hours after expiry is held: late_payment, no payout", async () => {
    const s = await session();
    await s.pay(usdc(400));
    await s.pay(usdc(600), { settledAt: new Date(Date.now() + 30 * 24 * 3600 * 1000) });
    const events = await db.sql()`select to_status from session_events where session_id = ${s.id} order by id`;
    expect(events.map((e) => e.to_status)).toEqual(["created", "pending", "partially_paid", "expired", "late_payment"]);
    expect(await s.payouts()).toEqual([]);
    expect(await s.failures()).toEqual([]);
    expect(await s.balance("session_held", s.id)).toBe(usdc(1000));
    expect(await s.balance("merchant_payable", s.accountId)).toBe(0n);
  });

  test("reading the same payment again moves nothing", async () => {
    const s = await session();
    const { repeat } = await s.pay(usdc(1000));
    expect((await repeat()).duplicates).toBe(1);
    expect(await s.payouts()).toHaveLength(1);
    expect(await s.balance("merchant_payable", s.accountId)).toBe(usdc(990));
  });

  test("a payment without a session is unallocated", async () => {
    const s = await session();
    await s.pay(usdc(500), { reference: null });
    const rows = await db.sql()`
      select e.account, e.amount::text from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
      join payments p on p.id = t.payment_id where p.operation_id = ${`ledger-${op}`} order by e.amount desc
    `;
    expect([...rows]).toEqual([
      { account: "custody", amount: usdc(500).toString() },
      { account: "unallocated", amount: (-usdc(500)).toString() },
    ]);
  });

  test("a session the ledger cannot settle is recorded as paid and marked for review, and never blocks the watcher", async () => {
    const s = await session();
    // As if an older Worker had recorded this first part without a ledger.
    await db.sql()`update checkout_sessions set paid_total = 40000000, status = 'partially_paid' where id = ${s.id}`;
    const original = console.error;
    const lines: string[] = [];
    console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      expect((await s.pay(usdc(600))).result.applied).toBe(1);
    } finally {
      console.error = original;
    }
    expect(await s.payouts()).toEqual([]);
    expect(await s.balance("session_held", s.id)).toBe(usdc(600));
    expect(lines.join()).toContain(s.id);
    const [stored] = await db.sql()`select status from checkout_sessions where id = ${s.id}`;
    expect(stored?.status).toBe("paid");
    const failures = await s.failures();
    expect(failures).toEqual([{ reason: expect.stringContaining("holds less than its amount") }]);
    // A later payment to the same session does not change the mark.
    await s.pay(usdc(100));
    expect(await s.failures()).toEqual(failures);
  });

  test("the database refuses an unbalanced transaction", async () => {
    const write = db.sql().begin(async (tx) => {
      const [t] = await tx`insert into ledger_transactions (kind, network, asset) values ('receipt', 'x', 'y') returning id`;
      await tx`insert into ledger_entries (transaction_id, account, amount) values (${t!.id}, 'custody', 5)`;
    });
    await expect(write).rejects.toThrow(/balance/);
  });

  test("the database refuses a transaction without entries", async () => {
    const write = Promise.resolve(db.sql()`insert into ledger_transactions (kind, network, asset) values ('receipt', 'x', 'y')`);
    await expect(write).rejects.toThrow(/has no entries/);
  });

  test("the database refuses to truncate the ledger", async () => {
    await (await session()).pay(usdc(1000));
    await expect(Promise.resolve(db.sql()`truncate ledger_entries`)).rejects.toThrow(/append-only/);
    await expect(Promise.resolve(db.sql()`truncate ledger_transactions cascade`)).rejects.toThrow(/append-only/);
  });

  test("the database refuses to change or delete the ledger", async () => {
    await (await session()).pay(usdc(1000));
    await expect(Promise.resolve(db.sql()`update ledger_entries set amount = 1`)).rejects.toThrow(/append-only/);
    await expect(Promise.resolve(db.sql()`delete from ledger_entries`)).rejects.toThrow(/append-only/);
    await expect(Promise.resolve(db.sql()`delete from ledger_transactions`)).rejects.toThrow(/append-only/);
  });
});

describe.skipIf(!hasDatabase)("0008 opens the ledger with existing payments", () => {
  const db = useTestDatabase("0008");

  test("a partly paid session keeps its balance and an old paid session gets no payout", async () => {
    const sql = db.sql();
    const network: NetworkId = STELLAR_TESTNET;
    await sql`insert into accounts (id, name) values ('acct_1', 'Cafe Lima')`;
    for (const [id, status] of [
      ["cs_part", "partially_paid"],
      ["cs_paid", "paid"],
    ] as const) {
      await sql`
        insert into checkout_sessions (id, account_id, amount, status, paid_total, expires_at, created_at)
        values (${id}, 'acct_1', 100000000, ${status}, 40000000, now() + interval '10 minutes', now())
      `;
      await sql`
        insert into payments (id, network, operation_id, transaction_hash, session_id, asset, amount, settled_at)
        values (${`pay_${id}`}, ${network}, ${id}, 'tx', ${id}, ${USDC}, 40000000, now())
      `;
    }
    await sql`
      insert into payments (id, network, operation_id, transaction_hash, asset, amount, settled_at, unallocated_reason)
      values ('pay_x', ${network}, 'x', 'tx', 'native', 7, now(), 'wrong_asset')
    `;
    await migrate(
      sql,
      (await loadMigrations()).filter((m) => m.name < "0009"),
    );
    const rows = await sql`
      select t.asset, e.account, e.owner_id, e.amount::int from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
      where e.account <> 'custody' order by e.amount, e.owner_id
    `;
    expect([...rows]).toEqual([
      { asset: USDC, account: "session_held", owner_id: "cs_paid", amount: -40000000 },
      { asset: USDC, account: "session_held", owner_id: "cs_part", amount: -40000000 },
      { asset: "native", account: "unallocated", owner_id: null, amount: -7 },
    ]);
    const [sum] = await sql`select sum(amount)::int as total from ledger_entries`;
    expect(sum?.total).toBe(0);
    expect(await sql`select 1 from payouts`).toHaveLength(0);
  });
});
