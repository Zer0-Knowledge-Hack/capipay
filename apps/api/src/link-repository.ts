import type { Sql } from "postgres";

export interface PaymentLink {
  id: string;
  accountId: string;
  storeId: string;
  name: string;
  amount: bigint;
  sessionTtlSeconds: number;
  active: boolean;
  createdAt: Date;
  deactivatedAt: Date | null;
}

export interface NewPaymentLink {
  id: string;
  accountId: string;
  /** Null: the default store of the account. */
  storeId: string | null;
  name: string;
  amount: bigint;
  sessionTtlSeconds: number;
}

export interface PaymentLinkRepository {
  createPaymentLink(link: NewPaymentLink): Promise<PaymentLink>;
  /** Only the account's own link; null for an unknown ID or another account's link. */
  getPaymentLink(accountId: string, id: string): Promise<PaymentLink | null>;
  /** Any account's link, active or not: for a buyer opening it. */
  findPaymentLink(id: string): Promise<PaymentLink | null>;
  listPaymentLinks(accountId: string): Promise<PaymentLink[]>;
  /** Idempotent: a link already inactive is returned unchanged. */
  deactivatePaymentLink(accountId: string, id: string): Promise<PaymentLink | null>;
  storeBelongsTo(accountId: string, storeId: string): Promise<boolean>;
}

interface PaymentLinkRow {
  id: string;
  account_id: string;
  store_id: string;
  name: string;
  amount: string;
  session_ttl_seconds: number;
  active: boolean;
  created_at: Date;
  deactivated_at: Date | null;
}

// postgres.js returns bigint columns as strings; they become bigint here and nowhere else.
export const toPaymentLink = (row: PaymentLinkRow): PaymentLink => ({
  id: row.id,
  accountId: row.account_id,
  storeId: row.store_id,
  name: row.name,
  amount: BigInt(row.amount),
  sessionTtlSeconds: row.session_ttl_seconds,
  active: row.active,
  createdAt: row.created_at,
  deactivatedAt: row.deactivated_at,
});

export function createPaymentLinkRepository(sql: Sql): PaymentLinkRepository {
  return {
    async createPaymentLink(link) {
      const [row] = await sql<PaymentLinkRow[]>`
        insert into payment_links (id, account_id, store_id, name, amount, session_ttl_seconds)
        values (${link.id}, ${link.accountId}, ${link.storeId}, ${link.name}, ${link.amount.toString()}, ${link.sessionTtlSeconds})
        returning *
      `;
      return toPaymentLink(row!);
    },

    async getPaymentLink(accountId, id) {
      const [row] = await sql<PaymentLinkRow[]>`select * from payment_links where id = ${id} and account_id = ${accountId}`;
      return row ? toPaymentLink(row) : null;
    },

    async findPaymentLink(id) {
      const [row] = await sql<PaymentLinkRow[]>`select * from payment_links where id = ${id}`;
      return row ? toPaymentLink(row) : null;
    },

    async listPaymentLinks(accountId) {
      const rows = await sql<PaymentLinkRow[]>`
        select * from payment_links where account_id = ${accountId} order by created_at desc, id desc
      `;
      return rows.map(toPaymentLink);
    },

    async deactivatePaymentLink(accountId, id) {
      const [row] = await sql<PaymentLinkRow[]>`
        update payment_links
        set active = false, deactivated_at = coalesce(deactivated_at, clock_timestamp())
        where id = ${id} and account_id = ${accountId}
        returning *
      `;
      return row ? toPaymentLink(row) : null;
    },

    async storeBelongsTo(accountId, storeId) {
      const [row] = await sql`select 1 from stores where id = ${storeId} and account_id = ${accountId}`;
      return row !== undefined;
    },
  };
}
