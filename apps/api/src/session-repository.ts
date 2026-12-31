import type { SessionReference, SessionStatus } from "@capipay/domain";
import type { Sql, TransactionSql } from "postgres";
import { heldStock } from "./catalog-repository";
import { recordSessionEvent } from "./session-events";

/** One line of a cart as it was sold. `unit_price` is in 7-decimal units. */
export interface SessionItem {
  product_id: string;
  variant_id: string;
  name: string;
  variant_name: string;
  unit_price: string;
  quantity: number;
}

export interface CheckoutSession {
  id: string;
  accountId: string;
  storeId: string;
  paymentLinkId: string | null;
  /** The person who made the charge. Null for a payment link or an API key. */
  createdBy: string | null;
  amount: bigint;
  /** Null for a sale of an amount alone. */
  items: SessionItem[] | null;
  /** One per network the session can be paid on. */
  references: SessionReference[];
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
  /** Null: the default store of the account. */
  storeId: string | null;
  paymentLinkId: string | null;
  createdBy: string | null;
  amount: bigint;
  /** With items, `storeId` is required: the stock is the one of that store. */
  items?: SessionItem[] | null;
  /** One per network the session can be paid on. */
  references: SessionReference[];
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
  constructor(readonly kind: "reference" | "idempotency_key") {
    super(`checkout session ${kind} already exists`);
    this.name = "SessionConflict";
  }
}

/** The store does not have enough left of an item, counting the carts that can still be paid. */
export class OutOfStock extends Error {
  constructor() {
    super("out of stock");
    this.name = "OutOfStock";
  }
}

export interface SessionRepository {
  /**
   * Inserts the session in `created` with its first event. Throws SessionConflict on a taken payment reference or key,
   * and OutOfStock when the store has fewer items left.
   */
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
  store_id: string;
  payment_link_id: string | null;
  created_by: string | null;
  amount: string;
  items: SessionItem[] | null;
  payment_references: SessionReference[] | null;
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
  createdBy: row.created_by,
  amount: BigInt(row.amount),
  items: row.items,
  references: row.payment_references ?? [],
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
  if (e.constraint_name === "session_references_value_key") return "reference";
  if (e.constraint_name === "checkout_sessions_idempotency_key_idx") return "idempotency_key";
  return null;
}

export function createSessionRepository(sql: Sql): SessionRepository {
  /** Every column of the session `s` plus its payment references. */
  const columns = sql`
    s.*, (
      select json_agg(json_build_object('network', r.network, 'type', r.type, 'value', r.value) order by r.network)
      from session_references r where r.session_id = s.id
    ) as payment_references
  `;
  /** Locks the stock of the cart, so two carts never take the same last item, and checks that there is enough. */
  async function assertStock(tx: TransactionSql, storeId: string, items: string): Promise<void> {
    const cart = tx`json_to_recordset(${items}::text::json) as i (variant_id text, quantity integer)`;
    await tx`
      select 1 from store_variants where store_id = ${storeId} and variant_id in (select variant_id from ${cart})
      order by variant_id for update
    `;
    // Another statement, so it sees what the carts before this one left.
    const missing = await tx`
      select 1 from ${cart}
      join store_variants sv on sv.store_id = ${storeId} and sv.variant_id = i.variant_id
      left join (${heldStock(sql, storeId)}) h on h.variant_id = i.variant_id
      where sv.stock - coalesce(h.quantity, 0) < i.quantity limit 1
    `;
    if (missing.length > 0) throw new OutOfStock();
  }

  return {
    async createSession(s) {
      const items = s.items ? JSON.stringify(s.items) : null;
      try {
        return await sql.begin(async (tx) => {
          if (items !== null) await assertStock(tx, s.storeId!, items);
          const [row] = await tx<SessionRow[]>`
            insert into checkout_sessions (
              id, account_id, store_id, payment_link_id, created_by, amount, items, status, expires_at,
              idempotency_key, idempotency_fingerprint, created_at, updated_at
            ) values (
              ${s.id}, ${s.accountId}, ${s.storeId}, ${s.paymentLinkId}, ${s.createdBy}, ${s.amount.toString()}, ${items}::text::jsonb,
              'created', ${s.expiresAt}, ${s.idempotency?.key ?? null}, ${s.idempotency?.fingerprint ?? null},
              ${s.createdAt}, ${s.createdAt}
            ) returning *
          `;
          for (const r of s.references) {
            await tx`insert into session_references (session_id, network, type, value) values (${s.id}, ${r.network}, ${r.type}, ${r.value})`;
          }
          await recordSessionEvent(tx, s.id, null, "created", s.createdAt);
          return toSession({ ...row!, payment_references: s.references });
        });
      } catch (error) {
        const kind = conflictKind(error);
        throw kind ? new SessionConflict(kind) : error;
      }
    },

    async getSession(accountId, id) {
      const [row] = await sql<SessionRow[]>`select ${columns} from checkout_sessions s where id = ${id} and account_id = ${accountId}`;
      return row ? toSession(row) : null;
    },

    async findSession(id) {
      const [row] = await sql<SessionRow[]>`select ${columns} from checkout_sessions s where id = ${id}`;
      return row ? toSession(row) : null;
    },

    async transition(id, from, to) {
      return sql.begin(async (tx) => {
        const [row] = await tx<SessionRow[]>`
          update checkout_sessions s set status = ${to}, updated_at = clock_timestamp()
          where id = ${id} and status = ${from}
          returning ${columns}
        `;
        if (!row) return null;
        await recordSessionEvent(tx, id, from, to);
        return toSession(row);
      });
    },

    async findByIdempotencyKey(accountId, key) {
      const [row] = await sql<SessionRow[]>`
        select ${columns} from checkout_sessions s where account_id = ${accountId} and idempotency_key = ${key}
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
