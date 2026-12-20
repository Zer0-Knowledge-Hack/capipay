import { describe, expect, test } from "bun:test";
import { MAX_MEMO_ID, reconcile, type IncomingPayment, type SessionSnapshot } from "@capipay/domain";
import type { Sql } from "postgres";
import { createPaymentRepository } from "../src/payment-repository";
import { TESTNET_USDC } from "../src/public-routes";

const payment = (memo: bigint | null, operationId = "1"): IncomingPayment => ({
  operationId,
  transactionHash: `tx${operationId}`,
  successful: true,
  asset: { type: "credit", code: TESTNET_USDC.code, issuer: TESTNET_USDC.issuer },
  amount: 50_000_000n,
  memo: memo === null ? null : { type: "id", value: memo },
  ledgerClosedAt: new Date(),
});

/** A stand-in for the postgres client: records every query, finds no existing row, and accepts inserts. */
function fakeSql() {
  const queries: { text: string; values: unknown[] }[] = [];
  const tx = (strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join("?"), values });
    return Promise.resolve(strings[0]!.includes("insert into payments") ? [{ id: "pay_x" }] : []);
  };
  const sql = { begin: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as Sql;
  return { sql, queries };
}

describe("payment repository memo guard (no database)", () => {
  const outOfRange = [MAX_MEMO_ID + 1n, 2n ** 64n - 1n, 0n, -1n];

  for (const memo of outOfRange) {
    test(`memo ${memo} never reaches the checkout_sessions bigint lookup and is recorded as unknown_memo`, async () => {
      const { sql, queries } = fakeSql();
      let seen: SessionSnapshot | null | undefined;
      const outcome = await createPaymentRepository(sql).recordPayment(payment(memo), (session) => {
        seen = session;
        return reconcile({ payment: payment(memo), session, usdc: TESTNET_USDC });
      });
      expect(outcome).toBe("unallocated");
      expect(seen).toBeNull();
      expect(queries.some((q) => q.text.includes("checkout_sessions"))).toBe(false);
      const insert = queries.find((q) => q.text.includes("insert into payments"));
      expect(insert).toBeDefined();
      expect(insert!.values).toContain("unknown_memo");
    });
  }

  test("the largest valid memo still reaches the session lookup, as a decimal string", async () => {
    const { sql, queries } = fakeSql();
    await createPaymentRepository(sql).recordPayment(payment(MAX_MEMO_ID), (session) =>
      reconcile({ payment: payment(MAX_MEMO_ID), session, usdc: TESTNET_USDC }),
    );
    const lookup = queries.find((q) => q.text.includes("checkout_sessions"));
    expect(lookup?.values).toEqual([MAX_MEMO_ID.toString()]);
  });
});
