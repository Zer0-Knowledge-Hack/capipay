import { describe, expect, test } from "bun:test";
import { memoReference, parseUsdc, reconcile, type IncomingPayment, type SessionSnapshot, type Token } from "../src";

const USDC: Token = {
  network: "stellar:testnet",
  symbol: "USDC",
  decimals: 7,
  asset: "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};
const EXPIRES = new Date("2026-12-18T10:10:00Z");
const BEFORE = new Date("2026-12-18T10:05:00Z");
const AFTER = new Date("2026-12-18T10:15:00Z");

function payment(over: Partial<IncomingPayment> = {}): IncomingPayment {
  return {
    network: USDC.network,
    operationId: "1",
    transactionHash: "abc",
    successful: true,
    asset: USDC.asset,
    amount: parseUsdc("18.00"),
    reference: memoReference(42n),
    settledAt: BEFORE,
    ...over,
  };
}

function session(over: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    id: "cs_1",
    status: "pending",
    amount: parseUsdc("18.00"),
    paidTotal: 0n,
    overpaidAmount: 0n,
    expiresAt: EXPIRES,
    ...over,
  };
}

const run = (p: IncomingPayment, s: SessionSnapshot | null) => reconcile({ payment: p, session: s, accepted: [USDC] });

describe("payments that do not reach a session", () => {
  test("a failed transaction is ignored", () => {
    expect(run(payment({ successful: false }), session())).toEqual({ kind: "ignored" });
  });

  test("XLM is unallocated as wrong_asset", () => {
    expect(run(payment({ asset: "native" }), session())).toEqual({ kind: "unallocated", reason: "wrong_asset" });
  });

  test("USDC from another issuer is unallocated as wrong_asset", () => {
    const fake = payment({ asset: "USDC:GFAKE" });
    expect(run(fake, session())).toEqual({ kind: "unallocated", reason: "wrong_asset" });
  });

  test("the same asset ID on another network is wrong_asset", () => {
    expect(run(payment({ network: "stellar:pubnet" }), session())).toEqual({ kind: "unallocated", reason: "wrong_asset" });
  });

  test("any accepted token counts, on its own network only", () => {
    const base: Token = { network: "eip155:84532", symbol: "USDC", decimals: 6, asset: "0xabc" };
    const accepted = [USDC, base];
    const paid = payment({ network: base.network, asset: base.asset, reference: { type: "address", value: "0xdef" } });
    expect(reconcile({ payment: paid, session: session(), accepted })).toMatchObject({ kind: "applied", transitions: ["paid"] });
    const mixed = payment({ asset: base.asset });
    expect(reconcile({ payment: mixed, session: session(), accepted })).toEqual({ kind: "unallocated", reason: "wrong_asset" });
  });

  test("a missing or unmatched reference is unallocated as unknown_reference", () => {
    expect(run(payment({ reference: null }), null)).toEqual({ kind: "unallocated", reason: "unknown_reference" });
    expect(run(payment({ reference: { type: "memo_text", value: "42" } }), null)).toEqual({ kind: "unallocated", reason: "unknown_reference" });
  });

  test("under 0.10 USDC with no session is dust", () => {
    expect(run(payment({ amount: parseUsdc("0.09"), reference: null }), null)).toEqual({ kind: "unallocated", reason: "dust" });
  });
});

test("a zero amount is ignored", () => {
  expect(run(payment({ amount: 0n }), session())).toEqual({ kind: "ignored" });
});

describe("payments on an open session", () => {
  test("the exact amount pays a pending session", () => {
    expect(run(payment(), session())).toEqual({
      kind: "applied",
      sessionId: "cs_1",
      transitions: ["paid"],
      paidTotal: parseUsdc("18.00"),
      overpaidAmount: 0n,
    });
  });

  test("a created session passes through pending", () => {
    const d = run(payment(), session({ status: "created" }));
    expect(d.kind === "applied" && d.transitions).toEqual(["pending", "paid"]);
  });

  test("a short payment leaves it partially_paid", () => {
    const d = run(payment({ amount: parseUsdc("13.00") }), session());
    expect(d).toMatchObject({ kind: "applied", transitions: ["partially_paid"], paidTotal: parseUsdc("13.00") });
  });

  test("a top-up with the same memo completes it", () => {
    const d = run(payment({ amount: parseUsdc("5.00") }), session({ status: "partially_paid", paidTotal: parseUsdc("13.00") }));
    expect(d).toMatchObject({ kind: "applied", transitions: ["paid"], paidTotal: parseUsdc("18.00") });
  });

  test("a second short payment adds up without a new transition", () => {
    const d = run(payment({ amount: parseUsdc("2.00") }), session({ status: "partially_paid", paidTotal: parseUsdc("13.00") }));
    expect(d).toMatchObject({ kind: "applied", transitions: [], paidTotal: parseUsdc("15.00") });
  });

  test("an overpayment pays it and records the excess", () => {
    const d = run(payment({ amount: parseUsdc("20.00") }), session());
    expect(d).toMatchObject({ kind: "applied", transitions: ["paid"], overpaidAmount: parseUsdc("2.00") });
  });

  test("a dust-sized payment with a known memo still counts", () => {
    const d = run(payment({ amount: parseUsdc("0.05") }), session());
    expect(d).toMatchObject({ kind: "applied", transitions: ["partially_paid"], paidTotal: parseUsdc("0.05") });
  });
});

describe("payments after the session closed", () => {
  test("a duplicate on a paid session is recorded as excess", () => {
    const d = run(payment(), session({ status: "paid", paidTotal: parseUsdc("18.00") }));
    expect(d).toMatchObject({
      kind: "applied",
      transitions: [],
      paidTotal: parseUsdc("36.00"),
      overpaidAmount: parseUsdc("18.00"),
    });
  });

  test("a late payment on an expired session is accepted", () => {
    const d = run(payment({ settledAt: AFTER }), session({ status: "expired" }));
    expect(d).toMatchObject({ kind: "applied", transitions: ["late_payment", "paid"] });
  });

  test("a late payment the sweep has not seen yet expires the session first", () => {
    const d = run(payment({ settledAt: AFTER }), session({ status: "pending" }));
    expect(d).toMatchObject({ kind: "applied", transitions: ["expired", "late_payment", "paid"] });
  });

  test("a payment that closed before expiry is on time even if processed later", () => {
    const d = run(payment({ settledAt: BEFORE }), session({ status: "pending" }));
    expect(d).toMatchObject({ transitions: ["paid"] });
  });

  test("a payment that closed before expiry but arrives after the sweep goes through late_payment", () => {
    const d = run(payment({ settledAt: BEFORE }), session({ status: "expired" }));
    expect(d).toMatchObject({ kind: "applied", transitions: ["late_payment", "paid"] });
  });

  test("a payment whose ledger closed exactly at expiry is late", () => {
    const d = run(payment({ settledAt: EXPIRES }), session({ status: "pending" }));
    expect(d).toMatchObject({ transitions: ["expired", "late_payment", "paid"] });
  });

  test("a late duplicate on a paid session is still only excess", () => {
    const d = run(payment({ settledAt: AFTER }), session({ status: "paid", paidTotal: parseUsdc("18.00") }));
    expect(d).toMatchObject({ transitions: [], overpaidAmount: parseUsdc("18.00") });
  });

  test.each(["refunded", "partially_refunded"] as const)("a payment on a %s session is excess", (status) => {
    const d = run(payment(), session({ status, paidTotal: parseUsdc("18.00") }));
    expect(d).toMatchObject({ kind: "applied", transitions: [], overpaidAmount: parseUsdc("18.00") });
  });

  test("a short late payment stays in late_payment and later ones add up", () => {
    const first = run(payment({ amount: parseUsdc("10.00"), settledAt: AFTER }), session({ status: "expired" }));
    expect(first).toMatchObject({ transitions: ["late_payment"], paidTotal: parseUsdc("10.00") });
    const second = run(
      payment({ amount: parseUsdc("8.00"), settledAt: AFTER }),
      session({ status: "late_payment", paidTotal: parseUsdc("10.00") }),
    );
    expect(second).toMatchObject({ transitions: ["paid"], paidTotal: parseUsdc("18.00") });
  });

  test("an expired partially paid session keeps what it received", () => {
    const d = run(
      payment({ amount: parseUsdc("5.00"), settledAt: AFTER }),
      session({ status: "expired", paidTotal: parseUsdc("13.00") }),
    );
    expect(d).toMatchObject({ transitions: ["late_payment", "paid"], paidTotal: parseUsdc("18.00") });
  });

  test("a late overpayment is accepted through late_payment and the excess is recorded", () => {
    const d = run(payment({ amount: parseUsdc("25.00"), settledAt: AFTER }), session({ status: "expired" }));
    expect(d).toEqual({
      kind: "applied",
      sessionId: "cs_1",
      transitions: ["late_payment", "paid"],
      paidTotal: parseUsdc("25.00"),
      overpaidAmount: parseUsdc("7.00"),
    });
  });

  const LIMIT = EXPIRES.getTime() + 24 * 60 * 60 * 1000;

  test("a payment that closed exactly 24 hours after expiry still completes the session", () => {
    const d = run(payment({ settledAt: new Date(LIMIT) }), session({ status: "expired" }));
    expect(d).toMatchObject({ transitions: ["late_payment", "paid"] });
  });

  test("one second past the limit the money is held and the session stays in late_payment", () => {
    const d = run(payment({ settledAt: new Date(LIMIT + 1000) }), session({ status: "expired" }));
    expect(d).toMatchObject({ transitions: ["late_payment"], paidTotal: parseUsdc("18.00"), overpaidAmount: 0n });
  });

  test("a too late payment the sweep has not seen yet still ends in late_payment", () => {
    const d = run(payment({ settledAt: new Date(LIMIT + 1000) }), session({ status: "pending" }));
    expect(d).toMatchObject({ transitions: ["expired", "late_payment"] });
  });

  test("a partly paid session is never completed after the limit", () => {
    const d = run(
      payment({ amount: parseUsdc("25.00"), settledAt: new Date(LIMIT + 1000) }),
      session({ status: "late_payment", paidTotal: parseUsdc("10.00") }),
    );
    expect(d).toMatchObject({ transitions: [], paidTotal: parseUsdc("35.00"), overpaidAmount: 0n });
  });

  test("a duplicate on a paid session stays excess even after the limit", () => {
    const d = run(payment({ settledAt: new Date(LIMIT + 1000) }), session({ status: "paid", paidTotal: parseUsdc("18.00") }));
    expect(d).toMatchObject({ transitions: [], overpaidAmount: parseUsdc("18.00") });
  });

  test("a wrong-asset payment with a known memo never touches the session", () => {
    const xlm = payment({ asset: "native", reference: memoReference(42n) });
    expect(run(xlm, session({ status: "pending" }))).toEqual({ kind: "unallocated", reason: "wrong_asset" });
    const fake = payment({ asset: "USDC:GFAKE" });
    expect(run(fake, session({ status: "expired" }))).toEqual({ kind: "unallocated", reason: "wrong_asset" });
  });
});
