import type { SessionStatus } from "@capipay/domain";
import type { Sql } from "postgres";

export interface CheckoutSession {
  id: string;
  accountId: string;
  storeId: string | null;
  paymentLinkId: string | null;
  amount: bigint;
  memo: bigint;
  status: SessionStatus;
  paidTotal: bigint;
  overpaidAmount: bigint;
  expiresAt: Date;
  idempotencyFingerprint: string | null;
  createdAt: Date;
}

export interface NewCheckoutSession {
  id: string;
  accountId: string;
  storeId: string | null;
  paymentLinkId: string | null;
  amount: bigint;
  memo: bigint;
  expiresAt: Date;
  createdAt: Date;
  idempotency: { key: string; fingerprint: string } | null;
}

export interface SessionEvent {
  id: string;
  fromStatus: SessionStatus | null;
  toStatus: SessionStatus;
  createdAt: Date;
}

/** Why an insert failed on a unique constraint the caller can act on. */
export class SessionConflict extends Error {
  constructor(readonly kind: "memo" | "idempotency_key") {
    super(`checkout session ${kind} already exists`);
    this.name = "SessionConflict";
  }
}

export interface SessionRepository {
  /** Inserts the session in `created` with its first event. Throws SessionConflict on a taken memo or key. */
  createSession(session: NewCheckoutSession): Promise<CheckoutSession>;
  getSession(accountId: string, id: string): Promise<CheckoutSession | null>;
  /** Any account's session: for the public checkout, which must never expose who owns it. */
  findSession(id: string): Promise<CheckoutSession | null>;
  /**
   * Moves the session from `from` to `to` and records the event, only if it is still in `from`.
   * Returns null when another request changed it first. Callers check the move with the domain first.
   */
  transition(id: string, from: SessionStatus, to: SessionStatus): Promise<CheckoutSession | null>;
  findByIdempotencyKey(accountId: string, key: string): Promise<CheckoutSession | null>;
  /** Frees a key whose 24 h window has passed, so it can be used again. */
  releaseIdempotencyKey(sessionId: string): Promise<void>;
  listEvents(sessionId: string): Promise<SessionEvent[]>;
}

interface SessionRow {
  id: string;
  account_id: string;
  store_id: string | null;
  payment_link_id: string | null;
  amount: string;
  memo: string;
  status: SessionStatus;
  paid_total: string;
  overpaid_amount: string;
  expires_at: Date;
  idempotency_fingerprint: string | null;
  created_at: Date;
}

export const toSession = (row: SessionRow): CheckoutSession => ({
  id: row.id,
  accountId: row.account_id,
  storeId: row.store_id,
  paymentLinkId: row.payment_link_id,
  amount: BigInt(row.amount),
  memo: BigInt(row.memo),
  status: row.status,
  paidTotal: BigInt(row.paid_total),
  overpaidAmount: BigInt(row.overpaid_amount),
  expiresAt: row.expires_at,
  idempotencyFingerprint: row.idempotency_fingerprint,
  createdAt: row.created_at,
});

function conflictKind(error: unknown): SessionConflict["kind"] | null {
  const e = error as { code?: string; constraint_name?: string };
  if (e.code !== "23505") return null;
  if (e.constraint_name === "checkout_sessions_memo_key") return "memo";
  if (e.constraint_name === "checkout_sessions_idempotency_key_idx") return "idempotency_key";
  return null;
}

export function createSessionRepository(sql: Sql): SessionRepository {
  return {
    async createSession(s) {
      try {
        return await sql.begin(async (tx) => {
          const [row] = await tx<SessionRow[]>`
            insert into checkout_sessions (
              id, account_id, store_id, payment_link_id, amount, memo, status, expires_at,
              idempotency_key, idempotency_fingerprint, created_at, updated_at
            ) values (
              ${s.id}, ${s.accountId}, ${s.storeId}, ${s.paymentLinkId}, ${s.amount.toString()}, ${s.memo.toString()},
              'created', ${s.expiresAt}, ${s.idempotency?.key ?? null}, ${s.idempotency?.fingerprint ?? null},
              ${s.createdAt}, ${s.createdAt}
            )
            returning *
          `;
          await tx`insert into session_events (session_id, from_status, to_status, created_at) values (${s.id}, null, 'created', ${s.createdAt})`;
          return toSession(row!);
        });
      } catch (error) {
        const kind = conflictKind(error);
        throw kind ? new SessionConflict(kind) : error;
      }
    },

    async getSession(accountId, id) {
      const [row] = await sql<SessionRow[]>`select * from checkout_sessions where id = ${id} and account_id = ${accountId}`;
      return row ? toSession(row) : null;
    },

    async findSession(id) {
      const [row] = await sql<SessionRow[]>`select * from checkout_sessions where id = ${id}`;
      return row ? toSession(row) : null;
    },

    async transition(id, from, to) {
      return sql.begin(async (tx) => {
        const [row] = await tx<SessionRow[]>`
          update checkout_sessions set status = ${to}, updated_at = clock_timestamp()
          where id = ${id} and status = ${from}
          returning *
        `;
        if (!row) return null;
        await tx`insert into session_events (session_id, from_status, to_status) values (${id}, ${from}, ${to})`;
        return toSession(row);
      });
    },

    async findByIdempotencyKey(accountId, key) {
      const [row] = await sql<SessionRow[]>`
        select * from checkout_sessions where account_id = ${accountId} and idempotency_key = ${key}
      `;
      return row ? toSession(row) : null;
    },

    async releaseIdempotencyKey(sessionId) {
      await sql`update checkout_sessions set idempotency_key = null, idempotency_fingerprint = null where id = ${sessionId}`;
    },

    async listEvents(sessionId) {
      const rows = await sql<{ id: string; from_status: SessionStatus | null; to_status: SessionStatus; created_at: Date }[]>`
        select id, from_status, to_status, created_at from session_events where session_id = ${sessionId} order by id
      `;
      return rows.map((r) => ({ id: String(r.id), fromStatus: r.from_status, toStatus: r.to_status, createdAt: r.created_at }));
    },
  };
}
