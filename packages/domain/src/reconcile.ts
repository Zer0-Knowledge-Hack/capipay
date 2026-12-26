import { MIN_PAYMENT_AMOUNT } from "./money";
import type { NetworkId, Token } from "./network";
import { assertTransition, isExpiredAt, isOpen, type SessionStatus } from "./session";

/**
 * What ties a payment to a session on one network: a memo on Stellar, an address or a reference key elsewhere.
 * The adapter chooses the types and writes each value in one canonical form, because it is compared as text.
 */
export type PaymentReference = { type: string; value: string };

/** The reference a session is paid with on one network. */
export type SessionReference = PaymentReference & { network: NetworkId };

/** One final payment to CapiPay, as read from its network. */
export type IncomingPayment = {
  network: NetworkId;
  /** Unique within its network, so each payment is processed exactly once. */
  operationId: string;
  transactionHash: string;
  successful: boolean;
  /** On-chain identity of the asset, in the same form as `Token.asset`. */
  asset: string;
  /** In 7-decimal units (see `fromTokenUnits`). */
  amount: bigint;
  reference: PaymentReference | null;
  /**
   * When the network settled it (the block or ledger time). Decides whether the payment was late, however much later it is processed,
   * unless the session was already expired by the sweep: then it can only go through late_payment.
   */
  settledAt: Date;
};

/** The state of the session the payment refers to. */
export type SessionSnapshot = {
  id: string;
  status: SessionStatus;
  amount: bigint;
  paidTotal: bigint;
  overpaidAmount: bigint;
  expiresAt: Date;
};

export type UnallocatedReason = "unknown_reference" | "dust" | "wrong_asset";

export type Reconciliation =
  | { kind: "ignored" }
  | { kind: "unallocated"; reason: UnallocatedReason }
  | {
      kind: "applied";
      sessionId: string;
      /** New statuses in order. Each one is a valid transition from the one before. */
      transitions: SessionStatus[];
      paidTotal: bigint;
      overpaidAmount: bigint;
    };

/**
 * How long after expiry a late payment can still complete a session: the longest a session can last
 * (docs/product-definition.md, section 5). Later money is held for the buyer and never settled to the merchant.
 */
export const LATE_PAYMENT_WINDOW_MS = 24 * 60 * 60 * 1000;

function isAccepted(payment: IncomingPayment, accepted: readonly Token[]): boolean {
  return accepted.some((token) => token.network === payment.network && token.asset === payment.asset);
}

/**
 * Decides what a payment does (week 1 part of the exception rules, docs/product-definition.md section 5).
 * Pure: the caller looks up the session by the payment's network and reference and stores the result.
 * Nothing here moves money. Excess and late funds are only recorded.
 *
 * Exactly-once is not enforced here. The caller must make the payment's network and `operationId` unique (a unique constraint
 * or an insert that reports a duplicate) in the same transaction that stores the result and moves the cursor.
 * Reconciling the same operation twice would count it twice.
 */
export function reconcile(input: {
  payment: IncomingPayment;
  session: SessionSnapshot | null;
  /** Every token CapiPay takes, on every network. */
  accepted: readonly Token[];
}): Reconciliation {
  const { payment, session, accepted } = input;
  if (!payment.successful || payment.amount <= 0n) return { kind: "ignored" };
  if (!isAccepted(payment, accepted)) return { kind: "unallocated", reason: "wrong_asset" };
  if (!session) {
    return { kind: "unallocated", reason: payment.amount < MIN_PAYMENT_AMOUNT ? "dust" : "unknown_reference" };
  }

  const paidTotal = session.paidTotal + payment.amount;
  const transitions: SessionStatus[] = [];
  let status = session.status;
  const move = (to: SessionStatus) => {
    assertTransition(status, to);
    transitions.push(to);
    status = to;
  };

  // A paid (or refunded) session takes no new status: the payment is a duplicate, kept as excess.
  if (status === "paid" || status === "partially_refunded" || status === "refunded") {
    return {
      kind: "applied",
      sessionId: session.id,
      transitions,
      paidTotal,
      overpaidAmount: session.overpaidAmount + payment.amount,
    };
  }

  // Once the sweep has expired a session there is no way back to paid except through late_payment,
  // even if the payment settled a moment before expiry.
  const late =
    status === "expired" ||
    status === "late_payment" ||
    isExpiredAt(session.expiresAt, payment.settledAt);
  if (late) {
    if (isOpen(status)) move("expired");
    if (status === "expired") move("late_payment");
  } else if (status === "created") {
    move("pending");
  }

  const tooLate = payment.settledAt.getTime() > session.expiresAt.getTime() + LATE_PAYMENT_WINDOW_MS;
  const completes = paidTotal >= session.amount && !tooLate;

  if (completes) move("paid");
  else if (status === "pending") move("partially_paid");

  return {
    kind: "applied",
    sessionId: session.id,
    transitions,
    paidTotal,
    // A session that is not paid owes the buyer everything it holds, so none of it is excess yet.
    overpaidAmount: completes ? paidTotal - session.amount : 0n,
  };
}
