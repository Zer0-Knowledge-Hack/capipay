import { MIN_PAYMENT_AMOUNT } from "./money";
import { assertTransition, isExpiredAt, isOpen, type SessionStatus } from "./session";

export type UsdcAsset = { code: string; issuer: string };

export type IncomingAsset = { type: "native" } | { type: "credit"; code: string; issuer: string };

export type IncomingMemo = { type: "id"; value: bigint } | { type: "text" | "hash" | "return"; value: string };

/** One payment operation into the receiving account, as read from the network. */
export type IncomingPayment = {
  /** Network operation ID. Unique, so each payment is processed exactly once. */
  operationId: string;
  transactionHash: string;
  successful: boolean;
  asset: IncomingAsset;
  amount: bigint;
  memo: IncomingMemo | null;
  /**
   * When the ledger closed. Decides whether the payment was late, however much later it is processed,
   * unless the session was already expired by the sweep: then it can only go through late_payment.
   */
  ledgerClosedAt: Date;
};

/** The state of the session whose memo the payment carries. */
export type SessionSnapshot = {
  id: string;
  status: SessionStatus;
  amount: bigint;
  paidTotal: bigint;
  overpaidAmount: bigint;
  expiresAt: Date;
};

export type UnallocatedReason = "unknown_memo" | "dust" | "wrong_asset";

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

/** The memo the payment carries, if it is a session memo (`MEMO_ID`). */
export function sessionMemo(payment: IncomingPayment): bigint | null {
  return payment.memo?.type === "id" ? payment.memo.value : null;
}

function isUsdc(asset: IncomingAsset, usdc: UsdcAsset): boolean {
  return asset.type === "credit" && asset.code === usdc.code && asset.issuer === usdc.issuer;
}

/**
 * Decides what a payment does (week 1 part of the exception rules, docs/product-definition.md section 5).
 * Pure: the caller looks up the session by `sessionMemo(payment)` and stores the result.
 * Nothing here moves money. Excess and late funds are only recorded.
 *
 * Exactly-once is not enforced here. The caller must make `payment.operationId` unique (a unique constraint
 * or an insert that reports a duplicate) in the same transaction that stores the result and moves the cursor.
 * Reconciling the same operation twice would count it twice.
 */
export function reconcile(input: {
  payment: IncomingPayment;
  session: SessionSnapshot | null;
  usdc: UsdcAsset;
}): Reconciliation {
  const { payment, session, usdc } = input;
  if (!payment.successful || payment.amount <= 0n) return { kind: "ignored" };
  if (!isUsdc(payment.asset, usdc)) return { kind: "unallocated", reason: "wrong_asset" };
  if (!session) {
    return { kind: "unallocated", reason: payment.amount < MIN_PAYMENT_AMOUNT ? "dust" : "unknown_memo" };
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
  // even if the payment's ledger closed a moment before expiry.
  const late =
    status === "expired" ||
    status === "late_payment" ||
    isExpiredAt(session.expiresAt, payment.ledgerClosedAt);
  if (late) {
    if (isOpen(status)) move("expired");
    if (status === "expired") move("late_payment");
  } else if (status === "created") {
    move("pending");
  }

  if (paidTotal >= session.amount) move("paid");
  else if (status === "pending") move("partially_paid");

  return {
    kind: "applied",
    sessionId: session.id,
    transitions,
    paidTotal,
    overpaidAmount: paidTotal > session.amount ? paidTotal - session.amount : 0n,
  };
}
