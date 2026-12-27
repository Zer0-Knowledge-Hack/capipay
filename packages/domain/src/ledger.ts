import { parseUsdc } from "./money";
import type { NetworkId } from "./network";

/**
 * - `custody`: what CapiPay holds on chain.
 * - `session_held`: paid into a session and not settled, or paid above its amount. Owner: the session.
 * - `merchant_payable`: settled and not paid out yet. Owner: the merchant account.
 * - `fees`: CapiPay's revenue.
 * - `unallocated`: received without a session.
 */
export type LedgerAccount = "custody" | "session_held" | "merchant_payable" | "fees" | "unallocated";

/** One side of a movement. Debits are positive and credits negative, so a movement always adds up to zero. */
export interface Posting {
  account: LedgerAccount;
  owner: string | null;
  amount: bigint;
}

export interface Balance {
  network: NetworkId;
  asset: string;
  amount: bigint;
}

/** What a merchant is owed on one network and asset once a session is paid. */
export interface Settlement {
  network: NetworkId;
  asset: string;
  /** What leaves the session: its amount, plus an excess too small to refund. */
  gross: bigint;
  /** On the session amount only. */
  fee: bigint;
  /** What the merchant receives. */
  net: bigint;
  postings: Posting[];
}

/** 1% per successful payment (docs/product-definition.md, section 6), in basis points. */
const FEE_BPS = 100n;

/** An excess under this goes to the merchant instead of staying refundable (docs/product-definition.md, section 5). */
export const SMALL_EXCESS_LIMIT = parseUsdc("0.10");

/** Rounds down: the fraction too small to split stays with the merchant. */
export function feeOn(gross: bigint): bigint {
  return (gross * FEE_BPS) / 10_000n;
}

export function receiptPostings(amount: bigint, sessionId: string | null): Posting[] {
  return [
    { account: "custody", owner: null, amount },
    { account: sessionId === null ? "unallocated" : "session_held", owner: sessionId, amount: -amount },
  ];
}

export function payoutPostings(accountId: string, net: bigint): Posting[] {
  return [
    { account: "merchant_payable", owner: accountId, amount: net },
    { account: "custody", owner: null, amount: -net },
  ];
}

/**
 * Splits a paid session into what the merchant is owed and the fee. Each part is settled on the network and
 * asset it was paid with. What the session holds above its amount is left there, owed to the buyer, unless it is
 * under 0.10 USDC in total: then it goes to the merchant (docs/product-definition.md, section 5). It is only added
 * to a part that is being settled, because a payout of its own could cost more than it is worth.
 */
export function settle(input: { sessionId: string; accountId: string; amount: bigint; held: Balance[] }): Settlement[] {
  const settlements: Settlement[] = [];
  const excess = input.held.reduce((sum, { amount }) => sum + amount, 0n) - input.amount;
  const givesExcess = excess < SMALL_EXCESS_LIMIT;
  let remaining = input.amount;
  for (const { network, asset, amount } of input.held) {
    const due = amount < remaining ? amount : remaining;
    if (due <= 0n) continue;
    remaining -= due;
    const gross = givesExcess ? amount : due;
    const fee = feeOn(due);
    const net = gross - fee;
    const postings: Posting[] = [
      { account: "session_held", owner: input.sessionId, amount: gross },
      { account: "merchant_payable", owner: input.accountId, amount: -net },
      { account: "fees", owner: null, amount: -fee },
    ];
    settlements.push({ network, asset, gross, fee, net, postings: postings.filter((p) => p.amount !== 0n) });
  }
  if (remaining > 0n) throw new Error(`Session ${input.sessionId} holds less than its amount and cannot be settled`);
  return settlements;
}
