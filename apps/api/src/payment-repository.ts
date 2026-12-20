import { isValidMemoId, sessionMemo } from "@capipay/domain";
import type { IncomingPayment, Reconciliation, SessionSnapshot, SessionStatus } from "@capipay/domain";
import type { Sql } from "postgres";
import { newId } from "./auth";

export type RecordOutcome = "applied" | "unallocated" | "ignored" | "duplicate";

export interface PaymentRepository {
  /**
   * Records one payment in a single transaction: locks the session its memo names, lets `decide`
   * (the domain's reconcile) choose the outcome, then stores the payment, the session's new totals
   * and one event per transition. A payment already recorded is a no-op ("duplicate").
   */
  recordPayment(payment: IncomingPayment, decide: (session: SessionSnapshot | null) => Reconciliation): Promise<RecordOutcome>;
  /** Moves every open session whose expiry is at or before `at` to `expired`, with its event. Returns how many. */
  expireSessions(at: Date): Promise<number>;
}

interface LockedSession {
  id: string;
  status: SessionStatus;
  amount: string;
  paid_total: string;
  overpaid_amount: string;
  expires_at: Date;
}

export function createPaymentRepository(sql: Sql): PaymentRepository {
  return {
    async recordPayment(payment, decide) {
      return sql.begin(async (tx) => {
        const [seen] = await tx`select 1 from payments where horizon_operation_id = ${payment.operationId}`;
        if (seen) return "duplicate" as const;

        // Anyone can send a MEMO_ID above 2^63-1 (or 0). It cannot name a session, and comparing it with the
        // bigint column would make Postgres fail the whole page, so it is treated as "no session".
        const sessionMemoId = sessionMemo(payment);
        const memo = sessionMemoId !== null && isValidMemoId(sessionMemoId) ? sessionMemoId : null;
        const [row] =
          memo === null
            ? []
            : await tx<LockedSession[]>`
                select id, status, amount, paid_total, overpaid_amount, expires_at
                from checkout_sessions where memo = ${memo.toString()} for update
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

        const asset = payment.asset.type === "credit" ? payment.asset : null;
        const inserted = await tx`
          insert into payments (
            id, horizon_operation_id, transaction_hash, session_id, asset_code, asset_issuer,
            amount, memo_type, memo, ledger_closed_at, unallocated_reason
          ) values (
            ${newId("pay")}, ${payment.operationId}, ${payment.transactionHash},
            ${result.kind === "applied" ? result.sessionId : null}, ${asset?.code ?? null}, ${asset?.issuer ?? null},
            ${payment.amount.toString()}, ${payment.memo?.type ?? null}, ${payment.memo?.value.toString() ?? null},
            ${payment.ledgerClosedAt}, ${result.kind === "unallocated" ? result.reason : null}
          )
          on conflict (horizon_operation_id) do nothing
          returning id
        `;
        // Another tick recorded it between the check and the insert: leave everything as it is.
        if (inserted.length === 0) return "duplicate" as const;
        if (result.kind === "unallocated") return "unallocated" as const;

        const finalStatus = result.transitions.at(-1) ?? session!.status;
        await tx`
          update checkout_sessions
          set status = ${finalStatus}, paid_total = ${result.paidTotal.toString()},
              overpaid_amount = ${result.overpaidAmount.toString()}, updated_at = clock_timestamp()
          where id = ${result.sessionId}
        `;
        let from = session!.status;
        for (const to of result.transitions) {
          await tx`insert into session_events (session_id, from_status, to_status) values (${result.sessionId}, ${from}, ${to})`;
          from = to;
        }
        return "applied" as const;
      });
    },

    async expireSessions(at) {
      const rows = await sql`
        with due as (
          select id, status from checkout_sessions
          where status in ('created', 'pending', 'partially_paid') and expires_at <= ${at}
          for update skip locked
        ), moved as (
          update checkout_sessions c set status = 'expired', updated_at = clock_timestamp()
          from due where c.id = due.id
          returning c.id, due.status as from_status
        )
        insert into session_events (session_id, from_status, to_status)
        select id, from_status, 'expired' from moved
        returning session_id
      `;
      return rows.length;
    },
  };
}
