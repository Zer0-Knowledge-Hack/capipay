import { describe, expect, test } from "bun:test";
import { PaymentSourceError, type PayoutOrder } from "@capipay/domain";
import { Keypair, Networks, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk/base";
import { ACCEPTED_TOKENS } from "../src/networks";
import { createStellarPayouts } from "../src/stellar-payouts";
import { ADDRESS } from "./api";

const HORIZON = "https://horizon.test";
const source = Keypair.random();
const NOW = new Date("2026-12-24T12:00:00Z");
const order: PayoutOrder = { id: "po_1", asset: ACCEPTED_TOKENS[0]!.asset, amount: 178_200_000n, destination: { address: ADDRESS, memo: null } };
const prepared = { transactionHash: "abc", envelope: "AAAA", validUntil: new Date("2026-12-24T12:02:00Z") };

/** Answers by path. A missing path is a 404, as Horizon does for an unknown transaction. */
function setup(routes: Record<string, unknown> = {}, over: { secret?: string; account?: string } = {}) {
  const calls: { path: string; body: string | null }[] = [];
  const channel = createStellarPayouts({
    horizonUrl: HORIZON,
    account: over.account ?? source.publicKey(),
    secret: over.secret ?? source.secret(),
    now: () => NOW,
    fetch: async (url, init) => {
      const path = url.slice(HORIZON.length);
      calls.push({ path, body: init?.body === undefined ? null : String(init.body) });
      const answer = routes[path];
      if (answer instanceof Error) throw answer;
      if (answer instanceof Response) return answer;
      return answer === undefined ? new Response("{}", { status: 404 }) : Response.json(answer);
    },
  });
  return { channel, calls };
}

const ledgerAt = (closed_at: string) => ({ "/ledgers?order=desc&limit=1": { _embedded: { records: [{ paging_token: "1", closed_at }] } } });

describe("prepare", () => {
  const account = { [`/accounts/${source.publicKey()}`]: { sequence: "41" } };

  test("signs one payment of the exact amount and asset, valid for two minutes", async () => {
    const { channel, calls } = setup(account);
    const p = await channel.prepare(order);
    const tx = TransactionBuilder.fromXDR(p.envelope, Networks.TESTNET) as Transaction;
    expect(tx.source).toBe(source.publicKey());
    expect(tx.sequence).toBe("42");
    expect(tx.operations).toHaveLength(1);
    expect(tx.operations[0]).toMatchObject({ type: "payment", destination: ADDRESS, amount: "17.8200000" });
    expect(tx.operations[0]).toMatchObject({ asset: { code: "USDC", issuer: ACCEPTED_TOKENS[0]!.asset.split(":")[1] } });
    expect(tx.memo.type).toBe("none");
    expect(tx.timeBounds?.maxTime).toBe(String(p.validUntil.getTime() / 1000));
    expect(p.validUntil).toEqual(new Date("2026-12-24T12:02:00Z"));
    expect(p.transactionHash).toBe(Buffer.from(tx.hash()).toString("hex"));
    expect(source.verify(tx.hash(), tx.signatures[0]!.signature)).toBe(true);
    expect(calls.map((c) => c.path)).toEqual([`/accounts/${source.publicKey()}`]); // nothing was sent
  });

  test.each([
    [{ type: "id", value: "18446744073709551615" }, "id", "18446744073709551615"],
    [{ type: "text", value: "año" }, "text", "año"],
  ] as const)("carries the destination memo %p", async (memo, type, value) => {
    const p = await setup(account).channel.prepare({ ...order, destination: { address: ADDRESS, memo } });
    const tx = TransactionBuilder.fromXDR(p.envelope, Networks.TESTNET) as Transaction;
    expect(tx.memo.type).toBe(type);
    const raw = tx.memo.value;
    expect(raw instanceof Uint8Array ? new TextDecoder().decode(raw) : String(raw)).toBe(value);
  });

  test("refuses to pay CapiPay's own account", async () => {
    const own = { ...order, destination: { address: source.publicKey(), memo: null } };
    await expect(setup(account).channel.prepare(own)).rejects.toThrow(/own account/);
  });
});

describe("the key", () => {
  test("must belong to the receiving account, and the error never shows it", () => {
    const other = Keypair.random();
    for (const secret of [other.secret(), "SNOTAKEY"]) {
      let message = "";
      try {
        setup({}, { secret });
      } catch (error) {
        message = String(error);
      }
      expect(message).toContain("PAYOUT_SECRET");
      expect(message).not.toContain(secret);
    }
  });
});

describe("outcome", () => {
  test("a successful transaction is confirmed", async () => {
    const { channel } = setup({ ...ledgerAt("2026-12-24T12:01:00Z"), "/transactions/abc": { successful: true, result_xdr: "x" } });
    expect(await channel.outcome(prepared)).toEqual({ kind: "confirmed" });
  });

  test("a failed transaction says why", async () => {
    const result_xdr = "AAAAAAAAAGT/////AAAAAQAAAAAAAAAB////+gAAAAA=";
    const { channel } = setup({ ...ledgerAt("2026-12-24T12:01:00Z"), "/transactions/abc": { successful: false, result_xdr } });
    expect(await channel.outcome(prepared)).toEqual({ kind: "failed", error: '{"tx_failed":[{"op_inner":{"payment":"no_trust"}}]}' });
  });

  test("a missing transaction is unknown up to its deadline and expired after it, in ledger time", async () => {
    expect(await setup(ledgerAt("2026-12-24T12:02:00Z")).channel.outcome(prepared)).toEqual({ kind: "unknown" });
    expect(await setup(ledgerAt("2026-12-24T12:02:01Z")).channel.outcome(prepared)).toEqual({ kind: "expired" });
  });

  test("the ledger is read before the transaction, so one that lands in between is never called expired", async () => {
    const { channel, calls } = setup(ledgerAt("2026-12-24T12:05:00Z"));
    await channel.outcome(prepared);
    expect(calls.map((c) => c.path)).toEqual(["/ledgers?order=desc&limit=1", "/transactions/abc"]);
  });

  test("a Horizon error is never read as a missing transaction", async () => {
    for (const answer of [new Response("busy", { status: 503 }), new Error("reset")]) {
      const { channel } = setup({ ...ledgerAt("2026-12-24T12:05:00Z"), "/transactions/abc": answer });
      await expect(channel.outcome(prepared)).rejects.toBeInstanceOf(PaymentSourceError);
    }
  });
});

describe("submit", () => {
  test("posts the envelope, and a refusal is left for outcome to judge", async () => {
    const refused = new Response(JSON.stringify({ extras: { result_codes: { transaction: "tx_bad_seq" } } }), { status: 400 });
    const { channel, calls } = setup({ "/transactions": refused });
    const original = console.error;
    console.error = () => {};
    try {
      await channel.submit("AA+/=");
    } finally {
      console.error = original;
    }
    expect(calls).toEqual([{ path: "/transactions", body: "tx=AA%2B%2F%3D" }]);
  });
});
