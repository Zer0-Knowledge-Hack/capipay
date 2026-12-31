import { describe, expect, test } from "bun:test";
import { Account, Keypair, Networks } from "@stellar/stellar-sdk";
import { buildBuyUsdcTx, hashOf, pickPayout, retry, runDemo, type DemoIo } from "../scripts/demo-tools";
import { TESTNET_USDC } from "../src/networks";
import { RECEIVING } from "./fakes";

const BUYER = Keypair.random().publicKey();
const MERCHANT = Keypair.random().publicKey();

/** A CapiPay that marks the session as paid once the wallet has sent enough. */
function fakeDemo(options: { payout?: boolean; asset?: string; network?: string; settles?: boolean } = {}) {
  const lines: string[] = [];
  const sent: { to: string; amount: string }[] = [];
  let paid = 0;
  let clock = 0;
  const session = () => {
    const seen = options.settles === false ? 0 : paid;
    return {
      id: "cs_demo",
      status: seen >= 50 ? "paid" : seen > 0 ? "partially_paid" : "pending",
      amount: "0.50",
      paid_total: (seen / 100).toFixed(2),
      instructions:
        seen >= 50
          ? null
          : {
              network: options.network ?? "testnet",
              destination: RECEIVING,
              muxed_destination: "MDEMO",
              amount: ((50 - seen) / 100).toFixed(2),
              asset_code: "USDC",
              asset_issuer: options.asset ?? TESTNET_USDC.issuer,
            },
    };
  };
  const bought: string[] = [];
  const io: DemoIo = {
    openSession: async () => session(),
    getSession: async () => session(),
    wallet: {
      address: BUYER,
      prepare: async (amount) => (bought.push(amount), "tx-prepare"),
      pay: async (to, amount) => {
        sent.push({ to, amount });
        paid += Math.round(Number(amount) * 100);
        return { hash: `tx-pay-${sent.length}`, at: new Date(clock) };
      },
    },
    findPayout: async (p) => (options.payout === false ? null : { hash: "tx-payout", to: MERCHANT, amount: p.amount }),
    log: (line) => void lines.push(line),
    wait: async (ms) => void (clock += ms),
    now: () => clock,
  };
  return { io, sent, bought, text: () => lines.join("\n") };
}

describe("runDemo", () => {
  test("pays the exact amount to the M address and shows both transactions", async () => {
    const d = fakeDemo();
    await runDemo(d.io, { short: false });
    expect(d.bought).toEqual(["0.50"]);
    expect(d.sent).toEqual([{ to: "MDEMO", amount: "0.50" }]);
    expect(d.text()).toContain("/tx/tx-pay-1");
    expect(d.text()).toContain("/tx/tx-payout");
    expect(d.text()).toContain("0.495 USDC");
  });

  test("a short payment is recognized, and the rest completes it", async () => {
    const d = fakeDemo();
    await runDemo(d.io, { short: true });
    expect(d.sent.map((p) => p.amount)).toEqual(["0.20", "0.30"]);
    expect(d.text()).toContain("partially_paid");
    expect(d.text()).toContain("0.30 USDC is missing");
  });

  test("does not say that a payout belongs to this session, because the public API does not tell", async () => {
    const d = fakeDemo();
    await runDemo(d.io, { short: false });
    expect(d.text()).toContain("does not link a payout to its session yet");
  });

  test("fails instead of claiming success when the payment is not detected", async () => {
    const d = fakeDemo({ settles: false });
    await expect(runDemo(d.io, { short: false })).rejects.toThrow(/not detected.*tx-pay-1/s);
    expect(d.text()).not.toContain("tx-payout");
  });

  test("fails when no payout is seen", async () => {
    await expect(runDemo(fakeDemo({ payout: false }).io, { short: false })).rejects.toThrow(/no payout of 0.495 USDC/);
  });

  test("sends nothing for another network or another asset", async () => {
    for (const wrong of [{ network: "public" }, { asset: Keypair.random().publicKey() }]) {
      const d = fakeDemo(wrong);
      await expect(runDemo(d.io, { short: false })).rejects.toThrow(/testnet USDC/);
      expect(d.bought).toEqual([]);
      expect(d.sent).toEqual([]);
    }
  });
});

test("the wallet trusts USDC and buys it with test XLM in one testnet transaction", () => {
  const tx = buildBuyUsdcTx(new Account(BUYER, "1"), { amount: 5_000_000n, sendMax: 4_000_000n, path: [], fee: "100" });
  expect(tx.networkPassphrase).toBe(Networks.TESTNET);
  expect(hashOf(tx)).toMatch(/^[0-9a-f]{64}$/);
  expect(tx.operations.map((op) => op.type)).toEqual(["changeTrust", "pathPaymentStrictReceive"]);
  expect(tx.operations[1]).toMatchObject({
    destination: BUYER,
    destAmount: "0.5000000",
    sendMax: "0.4000000",
    destAsset: { code: "USDC", issuer: TESTNET_USDC.issuer },
  });
});

describe("pickPayout", () => {
  const payout = {
    type: "payment",
    from: RECEIVING,
    to: MERCHANT,
    asset_code: "USDC",
    asset_issuer: TESTNET_USDC.issuer,
    amount: "0.4950000",
    created_at: "2026-12-27T10:00:20Z",
    transaction_hash: "right",
  };
  const wanted = { from: RECEIVING, amount: "0.495", since: new Date("2026-12-27T10:00:00Z") };

  test("takes the first payout after the payment, with its exact amount", () => {
    const later = { ...payout, transaction_hash: "later", created_at: "2026-12-27T10:01:00Z" };
    expect(pickPayout([later, payout], wanted)).toEqual({ hash: "right", to: MERCHANT, amount: "0.495" });
  });

  test("ignores everything that is not that payout", () => {
    const others = [
      { ...payout, created_at: "2026-12-27T09:59:59Z" },
      { ...payout, amount: "0.4900000" },
      { ...payout, from: BUYER, to: RECEIVING },
      { ...payout, asset_issuer: BUYER },
      { type: "create_account", created_at: payout.created_at, transaction_hash: "x" },
    ];
    expect(pickPayout(others, wanted)).toBeNull();
  });
});

describe("retry", () => {
  const noWait = async () => {};
  test("tries again when the connection fails, and gives up with the last error", async () => {
    let calls = 0;
    expect(
      await retry(async () => {
        if (++calls < 3) throw new Error("timeout");
        return "ok";
      }, noWait),
    ).toBe("ok");
    calls = 0;
    await expect(
      retry(async () => {
        calls++;
        throw new Error("timeout");
      }, noWait),
    ).rejects.toThrow("timeout");
    expect(calls).toBe(5);
  });

  test("does not repeat what the server refused", async () => {
    let calls = 0;
    const refused = Object.assign(new Error("bad request"), { response: { status: 400 } });
    await expect(
      retry(async () => {
        calls++;
        throw refused;
      }, noWait),
    ).rejects.toThrow("bad request");
    expect(calls).toBe(1);
  });
});
