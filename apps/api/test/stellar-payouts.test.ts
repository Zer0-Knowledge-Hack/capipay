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

/** Horizon accepts the request and never answers. */
const STALLED = Symbol("stalled");

/** Answers by path. A missing path is a 404, as Horizon does for an unknown transaction. */
function setup(routes: Record<string, unknown> = {}, over: { secret?: string; account?: string; timeoutMs?: number; now?: Date } = {}) {
  const calls: { path: string; body: string | null }[] = [];
  const channel = createStellarPayouts({
    horizonUrl: HORIZON,
    account: over.account ?? source.publicKey(),
    secret: over.secret ?? source.secret(),
    now: () => over.now ?? NOW,
    timeoutMs: over.timeoutMs,
    fetch: async (url, init) => {
      const path = url.slice(HORIZON.length);
      calls.push({ path, body: init?.body === undefined ? null : String(init.body) });
      const answer = routes[path];
      if (answer instanceof Error) throw answer;
      if (answer === STALLED) return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
      if (answer instanceof Response) return answer;
      return answer === undefined ? new Response("{}", { status: 404 }) : Response.json(answer);
    },
  });
  return { channel, calls };
}

const ledgerAt = (closed_at: string) => ({ "/ledgers?order=desc&limit=1": { _embedded: { records: [{ paging_token: "1", closed_at }] } } });

describe("prepare", () => {
  const [, issuer] = ACCEPTED_TOKENS[0]!.asset.split(":");
  const holding = (balance: string, asset_issuer = issuer, xlm = "5.0000000", selling_liabilities = "0.0000000") => [
    { asset_type: "native", balance: xlm, selling_liabilities },
    {
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer,
      balance,
      limit: "922337203685.4775807",
      buying_liabilities: "0.0000000",
      is_authorized: true,
    },
  ];
  const own = `/accounts/${source.publicKey()}`;
  const merchant = `/accounts/${ADDRESS}`;
  /** With one trustline, 1.5 XLM is reserved. */
  const reserve = { subentry_count: 1, num_sponsoring: 0, num_sponsored: 0 };
  const account = {
    [own]: { sequence: "41", ...reserve, balances: holding("17.8200000") },
    [merchant]: { sequence: "1", balances: holding("0.0000000") },
  };

  test("signs one payment of the exact amount and asset, valid for two minutes", async () => {
    const { channel, calls } = setup(account);
    const p = await channel.prepare(order, null);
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
    expect(calls.map((c) => c.path)).toEqual([merchant, own]); // nothing was sent
  });

  test.each([
    [{ type: "id", value: "18446744073709551615" }, "id", "18446744073709551615"],
    [{ type: "text", value: "año" }, "text", "año"],
  ] as const)("carries the destination memo %p", async (memo, type, value) => {
    const p = await setup(account).channel.prepare({ ...order, destination: { address: ADDRESS, memo } }, null);
    const tx = TransactionBuilder.fromXDR(p.envelope, Networks.TESTNET) as Transaction;
    expect(tx.memo.type).toBe(type);
    const raw = tx.memo.value;
    expect(raw instanceof Uint8Array ? new TextDecoder().decode(raw) : String(raw)).toBe(value);
  });

  test("refuses to pay CapiPay's own account", async () => {
    const toOwn = { ...order, destination: { address: source.publicKey(), memo: null } };
    await expect(setup(account).channel.prepare(toOwn, null)).rejects.toThrow(/own account/);
  });

  // Found before signing, so it costs no network fee and never holds the queue.
  test.each([
    ["the destination does not exist", { [merchant]: undefined }, /does not exist/],
    ["Horizon rejects the destination address", { [merchant]: new Response("bad", { status: 400 }) }, /address is rejected/],
    ["the destination has no trustline", { [merchant]: { sequence: "1", balances: [{ asset_type: "native", balance: "5" }] } }, /no trustline/],
    ["the trustline is for another issuer", { [merchant]: { sequence: "1", balances: holding("0", "GOTHER") } }, /no trustline/],
    ["CapiPay holds too little", { [own]: { sequence: "41", ...reserve, balances: holding("17.8199999") } }, /not hold enough USDC/],
  ])("does not sign when %s: only this payout waits", async (_case, routes, message) => {
    const error = await setup({ ...account, ...routes })
      .channel.prepare(order, null)
      .catch((e: unknown) => e);
    expect(String(error)).toMatch(message);
    expect(error).not.toBeInstanceOf(PaymentSourceError);
  });

  /** A merchant whose USDC trustline differs from an empty, unlimited one. */
  const merchantWith = (line: { balance?: string; limit?: string; buying_liabilities?: string; is_authorized?: boolean }) => {
    const [xlm, usdc] = holding("0.0000000");
    return { [merchant]: { sequence: "1", balances: [xlm, { ...usdc, ...line }] } };
  };

  test.each([
    ["the payout is one unit over the trustline limit", { limit: "17.8199999" }, /limit is too low/],
    ["the balance leaves too little room", { balance: "80.0000001", limit: "97.8200000" }, /limit is too low/],
    [
      "buying liabilities leave too little room",
      { balance: "80.0000000", limit: "100.0000000", buying_liabilities: "2.1800001" },
      /limit is too low/,
    ],
    ["the trustline is not authorized", { is_authorized: false }, /not authorized/],
  ])("does not sign when %s: only this payout waits", async (_case, line, message) => {
    const error = await setup({ ...account, ...merchantWith(line) })
      .channel.prepare(order, null)
      .catch((e: unknown) => e);
    expect(String(error)).toMatch(message);
    expect(error).not.toBeInstanceOf(PaymentSourceError);
  });

  test("signs a payout that fits the trustline exactly, counting balance and buying liabilities", async () => {
    const { channel } = setup({ ...account, ...merchantWith({ balance: "80.0000000", limit: "100.0000000", buying_liabilities: "2.1800000" }) });
    expect((await channel.prepare(order, null)).transactionHash).toHaveLength(64);
  });

  test.each([
    [
      "CapiPay cannot pay the network fee",
      { [own]: { sequence: "41", ...reserve, balances: holding("17.82", issuer, "1.5009999") } },
      /not hold enough XLM/,
    ],
    [
      "its XLM is committed to offers",
      { [own]: { sequence: "41", ...reserve, balances: holding("17.82", issuer, "5", "3.4990001") } },
      /not hold enough XLM/,
    ],
    [
      "its XLM is reserved for others",
      { [own]: { sequence: "41", ...reserve, num_sponsoring: 7, balances: holding("17.82") } },
      /not hold enough XLM/,
    ],
  ])("does not sign when %s: every payout waits", async (_case, routes, message) => {
    const error = await setup({ ...account, ...routes })
      .channel.prepare(order, null)
      .catch((e: unknown) => e);
    expect(String(error)).toMatch(message);
    expect(error).toBeInstanceOf(PaymentSourceError);
  });

  test("signs with exactly the fee above the reserve, which sponsors can lower", async () => {
    for (const [over, xlm] of [
      [{}, "1.5010000"],
      [{ num_sponsored: 1 }, "1.0010000"],
    ] as const) {
      const { channel } = setup({ ...account, [own]: { sequence: "41", ...reserve, ...over, balances: holding("17.82", issuer, xlm) } });
      expect((await channel.prepare(order, null)).transactionHash).toHaveLength(64);
    }
  });

  describe("after another payout", () => {
    /** The envelope of a payout signed with sequence 42, at `at`. */
    const last = async (at = NOW) => {
      const { channel } = setup(account, { now: at });
      return (await channel.prepare(order, null)).envelope;
    };
    const at = (sequence: string) => setup({ ...account, [own]: { sequence, ...reserve, balances: holding("17.82") } }).channel;

    test("does not sign when Horizon has not seen it yet: everything waits a moment", async () => {
      const error = await at("41")
        .prepare(order, await last())
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PaymentSourceError);
      expect(String(error)).toContain("behind");
    });

    test("signs once Horizon has seen it, also if the account did something else since", async () => {
      for (const [sequence, next] of [
        ["42", "43"],
        ["50", "51"],
      ] as const) {
        const p = await at(sequence).prepare(order, await last());
        expect((TransactionBuilder.fromXDR(p.envelope, Networks.TESTNET) as Transaction).sequence).toBe(next);
      }
    });

    test("an old one is not compared, so a testnet reset cannot stop payouts forever", async () => {
      const old = await last(new Date(NOW.getTime() - 13 * 60 * 1000));
      expect((await at("5").prepare(order, old)).transactionHash).toHaveLength(64);
    });

    test("one from another account is not compared", async () => {
      const other = Keypair.random();
      const routes = { ...account, [`/accounts/${other.publicKey()}`]: { sequence: "900", ...reserve, balances: holding("17.82") } };
      const theirs = await setup(routes, { account: other.publicKey(), secret: other.secret() }).channel.prepare(order, null);
      expect((await at("41").prepare(order, theirs.envelope)).transactionHash).toHaveLength(64);
    });
  });

  test("a Horizon that never answers is an error, so the loop can back off", async () => {
    const error = await setup({ ...account, [merchant]: STALLED }, { timeoutMs: 20 })
      .channel.prepare(order, null)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentSourceError);
  }, 1000);

  test("a Horizon error while checking is not blamed on the payout", async () => {
    const { channel } = setup({ ...account, [merchant]: new Response("busy", { status: 503 }) });
    await expect(channel.prepare(order, null)).rejects.toBeInstanceOf(PaymentSourceError);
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

  test("a missing transaction is unknown until ten minutes of ledger time after its deadline, in case a Horizon replica lags", async () => {
    for (const at of ["2026-12-24T12:02:01Z", "2026-12-24T12:12:00Z"]) {
      expect(await setup(ledgerAt(at)).channel.outcome(prepared)).toEqual({ kind: "unknown" });
    }
    expect(await setup(ledgerAt("2026-12-24T12:12:01Z")).channel.outcome(prepared)).toEqual({ kind: "expired" });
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

  test.each([
    [429, { "retry-after": "90" }, 90],
    [503, {}, null],
  ])("a busy Horizon (%p) is an error that says how long to wait", async (status, headers, retryAfterSeconds) => {
    const { channel } = setup({ "/transactions": new Response("busy", { status, headers }) });
    const error = await channel.submit("AAAA").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentSourceError);
    expect((error as PaymentSourceError).retryAfterSeconds).toBe(retryAfterSeconds);
  });
});
