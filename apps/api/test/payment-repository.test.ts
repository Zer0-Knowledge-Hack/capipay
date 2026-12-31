import { describe, expect, test } from "bun:test";
import { MAX_MEMO_ID, memoReference, reconcile, type IncomingPayment, type PaymentReference, type SessionSnapshot } from "@capipay/domain";
import type { Sql } from "postgres";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "../src/networks";
import { createPaymentRepository } from "../src/payment-repository";

const payment = (reference: PaymentReference | null): IncomingPayment => ({
  network: STELLAR_TESTNET,
  operationId: "1",
  transactionHash: "tx1",
  successful: true,
  asset: ACCEPTED_TOKENS[0]!.asset,
  amount: 50_000_000n,
  reference,
  settledAt: new Date(),
});

/** A stand-in for the postgres client: records every query, finds no existing row, and accepts inserts. */
function fakeSql() {
  const queries: { text: string; values: unknown[] }[] = [];
  const tx = (strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join("?"), values });
    return Promise.resolve(/insert into (payments|ledger_transactions)/.test(strings[0]!) ? [{ id: "1" }] : []);
  };
  const sql = { begin: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as Sql;
  return { sql, queries };
}

async function record(reference: PaymentReference | null) {
  const { sql, queries } = fakeSql();
  const p = payment(reference);
  let seen: SessionSnapshot | null | undefined;
  const outcome = await createPaymentRepository(sql).recordPayment(p, (session) => {
    seen = session;
    return reconcile({ payment: p, session, accepted: ACCEPTED_TOKENS });
  });
  return {
    outcome,
    seen,
    lookup: queries.find((q) => q.text.includes("checkout_sessions")),
    insert: queries.find((q) => q.text.includes("insert into payments")),
  };
}

describe("payment repository reference lookup (no database)", () => {
  // Anyone can send a memo above 2^63 - 1. It is compared as text, so it can never overflow a column and fail the page.
  for (const memo of [MAX_MEMO_ID, MAX_MEMO_ID + 1n, 2n ** 64n - 1n, 0n]) {
    test(`memo ${memo} is looked up as text and recorded as unknown_reference when no session has it`, async () => {
      const { outcome, seen, lookup, insert } = await record(memoReference(memo));
      expect(lookup?.values).toEqual([STELLAR_TESTNET, "memo_id", memo.toString()]);
      expect(seen).toBeNull();
      expect(outcome).toBe("unallocated");
      expect(insert!.values).toContain("unknown_reference");
    });
  }

  test("a payment without a reference looks up no session", async () => {
    const { outcome, seen, lookup } = await record(null);
    expect(lookup).toBeUndefined();
    expect(seen).toBeNull();
    expect(outcome).toBe("unallocated");
  });
});
