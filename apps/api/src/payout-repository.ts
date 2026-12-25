import { payoutPostings, type NetworkId, type PayoutOrder, type PreparedPayout } from "@capipay/domain";
import type { Sql } from "postgres";
import { postLedger } from "./ledger";

export interface OpenAttempt extends PreparedPayout {
  payoutId: string;
  /** How many attempts the payout has had, this one included. */
  attempts: number;
}

/** A payout whose turn has come. `destination` is null when the merchant has none on its network. */
export type DuePayout = Omit<PayoutOrder, "destination"> & { destination: PayoutOrder["destination"] | null; attempts: number };

/** Every write returns false, and changes nothing, when another sender got there first. */
export interface PayoutRepository {
  /** The attempt whose result is still unknown. At most one per network. */
  openAttempt(network: NetworkId): Promise<OpenAttempt | null>;
  /** The envelope of the last transaction that reached a ledger, whether it paid or failed there. */
  lastLanded(network: NetworkId): Promise<string | null>;
  /** The payout that has waited longest among those due. */
  nextDue(network: NetworkId): Promise<DuePayout | null>;
  /** Stores the signed transaction. Only after this returns true may it be sent. */
  startAttempt(network: NetworkId, order: PayoutOrder, prepared: PreparedPayout): Promise<boolean>;
  /** The merchant has the money: closes the attempt and the payout, and records it in the ledger. */
  confirm(attempt: OpenAttempt): Promise<boolean>;
  /** The transaction can never move money: the payout waits `delayMs` for a new one. */
  release(attempt: OpenAttempt, outcome: "failed" | "expired", error: string, delayMs: number): Promise<boolean>;
  /** Nothing could be signed: the payout waits `delayMs`. */
  defer(payoutId: string, error: string, delayMs: number): Promise<boolean>;
}

/** Another sender opened an attempt on this network first. */
function isOpenAttemptConflict(error: unknown): boolean {
  const e = error as { code?: string; constraint_name?: string };
  return e.code === "23505" && e.constraint_name === "payout_attempts_open_idx";
}

export function createPayoutRepository(sql: Sql): PayoutRepository {
  return {
    async openAttempt(network) {
      const [row] = await sql<{ payout_id: string; transaction_hash: string; envelope: string; valid_until: Date; attempts: number }[]>`
        select a.payout_id, a.transaction_hash, a.envelope, a.valid_until, p.attempts
        from payout_attempts a join payouts p on p.id = a.payout_id
        where a.network = ${network} and a.outcome is null
      `;
      if (!row) return null;
      const { payout_id, transaction_hash, envelope, valid_until, attempts } = row;
      return { payoutId: payout_id, transactionHash: transaction_hash, envelope, validUntil: valid_until, attempts };
    },

    async lastLanded(network) {
      const [row] = await sql<{ envelope: string }[]>`
        select envelope from payout_attempts
        where network = ${network} and outcome in ('confirmed', 'failed')
        order by created_at desc limit 1
      `;
      return row?.envelope ?? null;
    },

    async nextDue(network) {
      const [row] = await sql<
        { id: string; asset: string; net: string; attempts: number; address: string | null; memo_type: "id" | "text" | null; memo: string | null }[]
      >`
        select p.id, p.asset, p.net, p.attempts, d.address, d.memo_type, d.memo
        from payouts p left join payout_destinations d on d.account_id = p.account_id and d.network = p.network
        where p.network = ${network} and p.status = 'pending' and p.next_attempt_at <= clock_timestamp()
        order by p.next_attempt_at, p.id limit 1
      `;
      if (!row) return null;
      const memo = row.memo_type !== null && row.memo !== null ? { type: row.memo_type, value: row.memo } : null;
      return {
        id: row.id,
        asset: row.asset,
        amount: BigInt(row.net),
        attempts: row.attempts,
        destination: row.address === null ? null : { address: row.address, memo },
      };
    },

    async startAttempt(network, order, prepared) {
      try {
        return await sql.begin(async (tx) => {
          const [row] = await tx`
            update payouts set status = 'submitted', attempts = attempts + 1
            where id = ${order.id} and network = ${network} and status = 'pending' returning id
          `;
          if (!row) return false;
          await tx`
            insert into payout_attempts (transaction_hash, payout_id, network, address, envelope, valid_until)
            values (${prepared.transactionHash}, ${order.id}, ${network}, ${order.destination.address}, ${prepared.envelope}, ${prepared.validUntil})
          `;
          return true;
        });
      } catch (error) {
        if (isOpenAttemptConflict(error)) return false;
        throw error;
      }
    },

    async confirm(attempt) {
      return sql.begin(async (tx) => {
        const [closed] = await tx`
          update payout_attempts set outcome = 'confirmed'
          where transaction_hash = ${attempt.transactionHash} and outcome is null returning payout_id
        `;
        if (!closed) return false;
        const [p] = await tx<{ account_id: string; network: NetworkId; asset: string; net: string }[]>`
          update payouts set status = 'confirmed', confirmed_at = clock_timestamp(), last_error = null
          where id = ${attempt.payoutId} returning account_id, network, asset, net
        `;
        await postLedger(tx, {
          kind: "payout",
          network: p!.network,
          asset: p!.asset,
          payoutId: attempt.payoutId,
          postings: payoutPostings(p!.account_id, BigInt(p!.net)),
        });
        return true;
      });
    },

    async release(attempt, outcome, error, delayMs) {
      return sql.begin(async (tx) => {
        const [closed] = await tx`
          update payout_attempts set outcome = ${outcome}, error = ${error}
          where transaction_hash = ${attempt.transactionHash} and outcome is null returning payout_id
        `;
        if (!closed) return false;
        await tx`
          update payouts set status = 'pending', last_error = ${error},
            next_attempt_at = clock_timestamp() + ${delayMs} * interval '1 millisecond'
          where id = ${attempt.payoutId}
        `;
        return true;
      });
    },

    async defer(payoutId, error, delayMs) {
      const rows = await sql`
        update payouts set attempts = attempts + 1, last_error = ${error},
          next_attempt_at = clock_timestamp() + ${delayMs} * interval '1 millisecond'
        where id = ${payoutId} and status = 'pending' returning id
      `;
      return rows.length === 1;
    },
  };
}
