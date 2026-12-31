import { describe, expect, test } from "bun:test";
import { feeOn, parseUsdc, payoutPostings, receiptPostings, settle, SMALL_EXCESS_LIMIT, type Posting } from "../src";

const STELLAR = { network: "stellar:testnet", asset: "USDC:GA" } as const;
const BASE = { network: "eip155:84532", asset: "0xabc" } as const;
const total = (postings: Posting[]) => postings.reduce((sum, p) => sum + p.amount, 0n);

describe("feeOn", () => {
  test("is 1%, rounded down in the merchant's favor", () => {
    expect(feeOn(parseUsdc("18.00"))).toBe(parseUsdc("0.18"));
    expect(feeOn(parseUsdc("0.10"))).toBe(parseUsdc("0.001"));
    expect(feeOn(199n)).toBe(1n);
    expect(feeOn(99n)).toBe(0n);
  });
});

test("a receipt is owed to its session, or unallocated", () => {
  expect(receiptPostings(50n, "cs_1")).toEqual([
    { account: "custody", owner: null, amount: 50n },
    { account: "session_held", owner: "cs_1", amount: -50n },
  ]);
  expect(receiptPostings(50n, null)[1]).toEqual({ account: "unallocated", owner: null, amount: -50n });
});

test("a payout takes from custody what the merchant was owed", () => {
  expect(payoutPostings("acct_1", 50n)).toEqual([
    { account: "merchant_payable", owner: "acct_1", amount: 50n },
    { account: "custody", owner: null, amount: -50n },
  ]);
});

describe("settle", () => {
  const input = { sessionId: "cs_1", accountId: "acct_1", amount: parseUsdc("18.00") };

  test("splits the session amount into fee and net", () => {
    const [s, ...rest] = settle({ ...input, held: [{ ...STELLAR, amount: parseUsdc("18.00") }] });
    expect(rest).toEqual([]);
    expect(s).toEqual({
      ...STELLAR,
      gross: parseUsdc("18.00"),
      fee: parseUsdc("0.18"),
      net: parseUsdc("17.82"),
      postings: [
        { account: "session_held", owner: "cs_1", amount: parseUsdc("18.00") },
        { account: "merchant_payable", owner: "acct_1", amount: -parseUsdc("17.82") },
        { account: "fees", owner: null, amount: -parseUsdc("0.18") },
      ],
    });
    expect(total(s!.postings)).toBe(0n);
  });

  test("leaves what was overpaid in the session", () => {
    const [s] = settle({ ...input, held: [{ ...STELLAR, amount: parseUsdc("20.00") }] });
    expect(s?.gross).toBe(parseUsdc("18.00"));
  });

  test("an excess under 0.10 USDC goes to the merchant, without a fee on it", () => {
    const [s] = settle({ ...input, held: [{ ...STELLAR, amount: parseUsdc("18.0999999") }] });
    expect(s).toMatchObject({ gross: parseUsdc("18.0999999"), fee: parseUsdc("0.18"), net: parseUsdc("17.9199999") });
    expect(total(s!.postings)).toBe(0n);
  });

  test("an excess of 0.10 USDC or more stays whole in the session", () => {
    const [s] = settle({ ...input, held: [{ ...STELLAR, amount: parseUsdc("18.10") }] });
    expect(s).toMatchObject({ gross: parseUsdc("18.00"), fee: parseUsdc("0.18"), net: parseUsdc("17.82") });
  });

  test("the excess is measured across networks, and a small one goes with the part it was paid with", () => {
    const nets = (base: string) =>
      settle({
        ...input,
        held: [
          { ...STELLAR, amount: parseUsdc("10.00") },
          { ...BASE, amount: parseUsdc(base) },
        ],
      }).map((p) => p.net);
    expect(nets("8.05")).toEqual([parseUsdc("9.90"), parseUsdc("7.97")]);
    expect(nets("8.10")).toEqual([parseUsdc("9.90"), parseUsdc("7.92")]);
    const [first, ...rest] = settle({
      ...input,
      held: [
        { ...STELLAR, amount: parseUsdc("18.05") },
        { ...BASE, amount: parseUsdc("0.05") },
      ],
    });
    expect([first!.gross, rest]).toEqual([parseUsdc("18.00"), []]);
  });

  test("a session paid on two networks settles each part where it was paid", () => {
    const parts = settle({
      ...input,
      held: [
        { ...STELLAR, amount: parseUsdc("10.00") },
        { ...BASE, amount: parseUsdc("9.00") },
      ],
    });
    expect(parts.map((p) => [p.network, p.gross, p.net])).toEqual([
      ["stellar:testnet", parseUsdc("10.00"), parseUsdc("9.90")],
      ["eip155:84532", parseUsdc("8.00"), parseUsdc("7.92")],
    ]);
  });

  test("no part is created for a balance that is not needed or is empty", () => {
    const parts = settle({
      ...input,
      held: [
        { ...BASE, amount: 0n },
        { ...STELLAR, amount: parseUsdc("18.00") },
        { ...BASE, amount: 5n },
      ],
    });
    expect(parts.map((p) => p.network)).toEqual(["stellar:testnet"]);
  });

  test("refuses to settle more than the session holds", () => {
    expect(() => settle({ ...input, held: [{ ...STELLAR, amount: parseUsdc("17.99") }] })).toThrow(/holds/);
  });
});

// The minimum payment and the small excess are different rules that happen to share a value.
test("the small excess limit is its own 0.10 USDC, not the minimum payment", async () => {
  expect(SMALL_EXCESS_LIMIT).toBe(parseUsdc("0.10"));
  expect(await Bun.file(new URL("../src/ledger.ts", import.meta.url)).text()).not.toContain("MIN_PAYMENT_AMOUNT");
});
