import { expiresAt, formatUsdc, generateMemoId, type RandomBytes } from "@capipay/domain";
import { newId, randomBytes } from "./auth";
import { SessionConflict, type CheckoutSession, type SessionEvent, type SessionRepository } from "./session-repository";

/** A random 63-bit memo collides with odds near 2^-63; a few retries are plenty. */
const MEMO_ATTEMPTS = 5;

export interface SessionServiceDeps {
  sessions: SessionRepository;
  random?: RandomBytes;
  now?: () => Date;
}

export interface SessionInput {
  accountId: string;
  storeId: string | null;
  paymentLinkId: string | null;
  amount: bigint;
  ttlSeconds: number;
  idempotency: { key: string; fingerprint: string } | null;
}

/** Creates a session in `created` with a fresh memo, drawing again if the memo is taken. */
export async function insertSession(deps: SessionServiceDeps, input: SessionInput): Promise<CheckoutSession> {
  const random = deps.random ?? randomBytes;
  const createdAt = (deps.now ?? (() => new Date()))();
  for (let attempt = 0; attempt < MEMO_ATTEMPTS; attempt++) {
    try {
      return await deps.sessions.createSession({
        id: newId("cs", random),
        accountId: input.accountId,
        storeId: input.storeId,
        paymentLinkId: input.paymentLinkId,
        amount: input.amount,
        memo: generateMemoId(random),
        expiresAt: expiresAt(createdAt, input.ttlSeconds),
        createdAt,
        idempotency: input.idempotency,
      });
    } catch (error) {
      if (!(error instanceof SessionConflict && error.kind === "memo")) throw error;
    }
  }
  throw new Error(`No free memo after ${MEMO_ATTEMPTS} attempts`);
}

export const sessionJson = (s: CheckoutSession) => ({
  id: s.id,
  payment_link_id: s.paymentLinkId,
  store_id: s.storeId,
  status: s.status,
  amount: formatUsdc(s.amount),
  paid_total: formatUsdc(s.paidTotal),
  overpaid_amount: formatUsdc(s.overpaidAmount),
  currency: "USDC",
  memo: s.memo.toString(),
  expires_at: s.expiresAt.toISOString(),
  created_at: s.createdAt.toISOString(),
});

export const eventJson = (e: SessionEvent) => ({
  id: e.id,
  from_status: e.fromStatus,
  to_status: e.toStatus,
  created_at: e.createdAt.toISOString(),
});
