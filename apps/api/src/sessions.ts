import { expiresAt, formatUsdc, generateMemoId, memoReference, type RandomBytes } from "@capipay/domain";
import { ApiError } from "./app";
import { newId, randomBytes } from "./auth";
import { STELLAR_TESTNET, stellarMemo } from "./networks";
import { itemsJson } from "./carts";
import { OutOfStock, SessionConflict, type CheckoutSession, type SessionEvent, type SessionItem, type SessionRepository } from "./session-repository";

/** A random 63-bit memo collides with odds near 2^-63; a few retries are plenty. */
const REFERENCE_ATTEMPTS = 5;

export interface SessionServiceDeps {
  sessions: SessionRepository;
  random?: RandomBytes;
  now?: () => Date;
}

export interface SessionInput {
  accountId: string;
  storeId: string | null;
  paymentLinkId: string | null;
  createdBy: string | null;
  amount: bigint;
  items?: SessionItem[] | null;
  ttlSeconds: number;
  idempotency: { key: string; fingerprint: string } | null;
}

/** Creates a session in `created` with a fresh payment reference, drawing again if it is taken. */
export async function insertSession(deps: SessionServiceDeps, input: SessionInput): Promise<CheckoutSession> {
  const random = deps.random ?? randomBytes;
  const createdAt = (deps.now ?? (() => new Date()))();
  for (let attempt = 0; attempt < REFERENCE_ATTEMPTS; attempt++) {
    try {
      return await deps.sessions.createSession({
        id: newId("cs", random),
        accountId: input.accountId,
        storeId: input.storeId,
        paymentLinkId: input.paymentLinkId,
        createdBy: input.createdBy,
        amount: input.amount,
        items: input.items ?? null,
        references: [{ network: STELLAR_TESTNET, ...memoReference(generateMemoId(random)) }],
        expiresAt: expiresAt(createdAt, input.ttlSeconds),
        createdAt,
        idempotency: input.idempotency,
      });
    } catch (error) {
      if (error instanceof OutOfStock) throw new ApiError(422, "out_of_stock", "There is not enough stock of one of the items");
      if (!(error instanceof SessionConflict && error.kind === "reference")) throw error;
    }
  }
  throw new Error(`No free payment reference after ${REFERENCE_ATTEMPTS} attempts`);
}

export const sessionJson = (s: CheckoutSession) => ({
  id: s.id,
  payment_link_id: s.paymentLinkId,
  store_id: s.storeId,
  created_by: s.createdBy,
  status: s.status,
  amount: formatUsdc(s.amount),
  paid_total: formatUsdc(s.paidTotal),
  overpaid_amount: formatUsdc(s.overpaidAmount),
  currency: "USDC",
  items: itemsJson(s.items),
  memo: stellarMemo(s).toString(),
  expires_at: s.expiresAt.toISOString(),
  created_at: s.createdAt.toISOString(),
});

export const eventJson = (e: SessionEvent) => ({
  id: e.id,
  from_status: e.fromStatus,
  to_status: e.toStatus,
  created_at: e.createdAt.toISOString(),
});
