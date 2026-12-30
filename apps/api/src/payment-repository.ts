import { receiptPostings } from "@capipay/domain";
import type { IncomingPayment, NetworkId, Reconciliation, SessionSnapshot, SessionStatus } from "@capipay/domain";
import type { Sql } from "postgres";
import { newId } from "./auth";
import { postLedger, settleSession } from "./ledger";
import { recordSessionEvent } from "./session-events";

export type RecordOutcome = "applied" | "unallocated" | "ignored" | "duplicate";

export interface PaymentRepository {
  /**
   * Records one payment in a single transaction: locks the session its reference names, lets `decide`
   * (the domain's reconcile) choose the outcome, then stores the payment, its
   * ledger entries, the session's new totals and one event per transition. A session that becomes paid is
   * settled right there: it gets its payouts, or a mark in `settlement_failures` if the ledger cannot settle it.
   * A payment already recorded is a no-op ("duplicate").
   */
  recordPayment(payment: IncomingPayment, decide: (session: SessionSnapshot | null) => Reconciliation): Promise<RecordOutcome>;
  /**
   * Records that `network` was read up to `watermark`, then moves to `expired`, with its event, every open
   * session payable on it whose expiry that covers. A session also payable on other networks waits until
   * each of them was read past its expiry: a payment there may not have been seen yet. Commits in batches,
   * so a failure keeps the earlier ones expired. Returns how many.
   */
  expireSessions(network: NetworkId, watermark: Date): Promise<number>;
  /** How far `network` was read, or null if it never was. */
  readWatermark(network: NetworkId): Promise<Date | null>;
}

interface LockedSession {
  id: string;
  account_id: string;
  status: SessionStatus;
  amount: string;
  paid_total: string;
  overpaid_amount: string;
  expires_at: Date;
}

/** Sessions expired per transaction: each one is recorded on its own, so a backlog must not share one. */
const EXPIRY_BATCH_SIZE = 100;

export function createPaymentRepository(sql: Sql, { expiryBatchSize = EXPIRY_BATCH_SIZE } = {}): PaymentRepository {
  return {
    async recordPayment(payment, decide) {
      return sql.begin(async (tx) => {
        const [seen] = await tx`select 1 from payments where network = ${payment.network} and operation_id = ${payment.operationId}`;
        if (seen) return "duplicate" as const;

        // Compared as text, so a value out of range for a number (such as a memo above 2^63 - 1) just does not match.
        const { reference } = payment;
        const [row] =
          reference === null
            ? []
            : await tx<LockedSession[]>`
                select s.id, s.account_id, s.status, s.amount, s.paid_total, s.overpaid_amount, s.expires_at
                from session_references r join checkout_sessions s on s.id = r.session_id
                where r.network = ${payment.network} and r.type = ${reference.type} and r.value = ${reference.value}
                for update of s
              `;
        const session: SessionSnapshot | null = row
          ? {
              id: row.id,
              status: row.status,
              amount: BigInt(row.amount),
              paidTotal: BigInt(row.paid_total),
              overpaidAmount: BigInt(row.overpaid_amount),
              expiresAt: row.expires_at,
            }
          : null;

        const result = decide(session);
        if (result.kind === "ignored") return "ignored" as const;

        const inserted = await tx`
          insert into payments (
            id, network, operation_id, transaction_hash, session_id, asset,
            amount, reference_type, reference_value, settled_at, unallocated_reason
          ) values (
            ${newId("pay")}, ${payment.network}, ${payment.operationId}, ${payment.transactionHash},
            ${result.kind === "applied" ? result.sessionId : null}, ${payment.asset},
            ${payment.amount.toString()}, ${reference?.type ?? null}, ${reference?.value ?? null},
            ${payment.settledAt}, ${result.kind === "unallocated" ? result.reason : null}
          )
          on conflict (network, operation_id) do nothing
          returning id
        `;
        // Another tick recorded it between the check and the insert: leave everything as it is.
        if (inserted.length === 0) return "duplicate" as const;
        const { network, asset } = payment;
        const paymentId = inserted[0]!.id as string;
        const sessionId = result.kind === "applied" ? result.sessionId : null;
        await postLedger(tx, { kind: "receipt", network, asset, paymentId, postings: receiptPostings(payment.amount, sessionId) });
        if (result.kind === "unallocated") return "unallocated" as const;

        const finalStatus = result.transitions.at(-1) ?? session!.status;
        let from = session!.status;
        const record = async (to: SessionStatus) => {
          await recordSessionEvent(tx, result.sessionId, from, to);
          from = to;
        };
        // An event carries the totals as they are, and these two steps happen before the payment counts.
        const uncounted = result.transitions.filter((to) => to === "pending" || to === "expired");
        for (const to of uncounted) await record(to);
        await tx`
          update checkout_sessions
          set status = ${finalStatus}, paid_total = ${result.paidTotal.toString()},
              overpaid_amount = ${result.overpaidAmount.toString()}, updated_at = clock_timestamp()
          where id = ${result.sessionId}
        `;
        for (const to of result.transitions.slice(uncounted.length)) await record(to);
        if (result.transitions.includes("paid")) {
          await settleSession(tx, { id: result.sessionId, accountId: row!.account_id, amount: session!.amount });
        }
        return "applied" as const;
      });
    },

    async readWatermark(network) {
      const [row] = await sql<{ watermark: Date }[]>`select watermark from network_watermarks where network = ${network}`;
      return row?.watermark ?? null;
    },

    async expireSessions(network, watermark) {
      // Its own statement, before the sweep: when two networks finish at once, the later sweep sees both.
      await sql`
        insert into network_watermarks (network, watermark) values (${network}, ${watermark})
        on conflict (network) do update set watermark = greatest(network_watermarks.watermark, excluded.watermark)
      `;
      const expireBatch = () =>
        sql.begin(async (tx) => {
          const rows = await tx<{ id: string; from_status: SessionStatus }[]>`
            with due as (
              select s.id, s.status from checkout_sessions s
              where s.status in ('created', 'pending', 'partially_paid') and s.expires_at <= ${watermark}
                and exists (select 1 from session_references r where r.session_id = s.id and r.network = ${network})
                and not exists (
                  select 1 from session_references r left join network_watermarks w on w.network = r.network
                  where r.session_id = s.id and r.network <> ${network}
                    and (w.watermark is null or w.watermark < s.expires_at)
                )
              order by s.expires_at, s.id
              limit ${expiryBatchSize}
              for update of s skip locked
            ), moved as (
              update checkout_sessions c set status = 'expired', updated_at = clock_timestamp()
              from due where c.id = due.id
              returning c.id, due.status as from_status
            )
            select id, from_status from moved order by id
          `;
          for (const row of rows) await recordSessionEvent(tx, row.id, row.from_status, "expired");
          return rows.length;
        });
      let expired = 0;
      let batch: number;
      do {
        batch = await expireBatch();
        expired += batch;
      } while (batch === expiryBatchSize);
      return expired;
    },
  };
}
