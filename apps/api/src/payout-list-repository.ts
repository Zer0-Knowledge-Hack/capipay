import type { NetworkId } from "@capipay/domain";
import type { Sql } from "postgres";

/** A payout as its merchant may read it. `lastError` is internal: it is translated before it is shown. */
export interface MerchantPayout {
  id: string;
  sessionId: string;
  network: NetworkId;
  asset: string;
  gross: bigint;
  fee: bigint;
  net: bigint;
  status: "pending" | "submitted" | "confirmed";
  lastError: string | null;
  /** Whether the merchant has a payout address on this network right now. */
  hasDestination: boolean;
  /** Only the transaction that paid it. */
  transactionHash: string | null;
  createdAt: Date;
  confirmedAt: Date | null;
}

export interface PayoutListRepository {
  /** Only the account's own payout; null for an unknown ID or another account's. */
  getPayout(accountId: string, id: string): Promise<MerchantPayout | null>;
  /** Up to `limit` payouts, newest first, older than the payout `after`. Null when the account has no such payout. */
  listPayouts(accountId: string, page: { limit: number; after: string | null }): Promise<MerchantPayout[] | null>;
}

interface PayoutRow {
  id: string;
  session_id: string;
  network: NetworkId;
  asset: string;
  gross: string;
  fee: string;
  net: string;
  status: MerchantPayout["status"];
  last_error: string | null;
  has_destination: boolean;
  transaction_hash: string | null;
  created_at: Date;
  confirmed_at: Date | null;
}

const toPayout = (row: PayoutRow): MerchantPayout => ({
  id: row.id,
  sessionId: row.session_id,
  network: row.network,
  asset: row.asset,
  gross: BigInt(row.gross),
  fee: BigInt(row.fee),
  net: BigInt(row.net),
  status: row.status,
  lastError: row.last_error,
  hasDestination: row.has_destination,
  transactionHash: row.transaction_hash,
  createdAt: row.created_at,
  confirmedAt: row.confirmed_at,
});

export function createPayoutListRepository(sql: Sql): PayoutListRepository {
  const columns = sql`
    p.id, p.session_id, p.network, p.asset, p.gross, p.fee, p.net, p.status, p.last_error, p.created_at, p.confirmed_at,
    exists (select 1 from payout_destinations d where d.account_id = p.account_id and d.network = p.network) as has_destination,
    (select a.transaction_hash from payout_attempts a where a.payout_id = p.id and a.outcome = 'confirmed') as transaction_hash
  `;
  return {
    async getPayout(accountId, id) {
      const [row] = await sql<PayoutRow[]>`select ${columns} from payouts p where p.id = ${id} and p.account_id = ${accountId}`;
      return row ? toPayout(row) : null;
    },

    async listPayouts(accountId, { limit, after }) {
      if (after !== null) {
        const [known] = await sql`select 1 from payouts where id = ${after} and account_id = ${accountId}`;
        if (!known) return null;
      }
      // The position is compared in the database: a JavaScript date would lose the microseconds.
      const older = after === null ? sql`` : sql`and (p.created_at, p.id) < (select created_at, id from payouts where id = ${after})`;
      const rows = await sql<PayoutRow[]>`
        select ${columns} from payouts p where p.account_id = ${accountId} ${older}
        order by p.created_at desc, p.id desc limit ${limit}
      `;
      return rows.map(toPayout);
    },
  };
}
