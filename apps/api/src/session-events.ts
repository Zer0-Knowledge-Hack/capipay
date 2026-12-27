import { sessionEventPayload, type SessionStatus } from "@capipay/domain";
import type { TransactionSql } from "postgres";
import { newId } from "./auth";

/**
 * The only way a session status change is recorded: its event, plus one pending webhook delivery for each
 * endpoint of the account. Call it in the transaction that changes the status. The event carries the totals the
 * session row holds at that moment.
 */
export async function recordSessionEvent(
  tx: TransactionSql,
  sessionId: string,
  from: SessionStatus | null,
  to: SessionStatus,
  at: Date | null = null,
): Promise<void> {
  const [event] = await tx<{ id: string; created_at: Date }[]>`
    insert into session_events (session_id, from_status, to_status, created_at)
    values (${sessionId}, ${from}, ${to}, coalesce(${at}::timestamptz, clock_timestamp()))
    returning id, created_at
  `;
  // Locked so that an endpoint deleted right now cannot break the transaction that changes the status.
  const endpoints = await tx<{ id: string }[]>`
    select e.id from webhook_endpoints e join checkout_sessions s on s.account_id = e.account_id
    where s.id = ${sessionId} order by e.id for key share of e
  `;
  if (endpoints.length === 0) return;

  const [s] = await tx<{ amount: string; paid_total: string; overpaid_amount: string; store_id: string | null; payment_link_id: string | null }[]>`
    select amount, paid_total, overpaid_amount, store_id, payment_link_id from checkout_sessions where id = ${sessionId}
  `;
  const payload = sessionEventPayload({
    sessionId,
    from,
    to,
    at: event!.created_at,
    amount: BigInt(s!.amount),
    paidTotal: BigInt(s!.paid_total),
    overpaidAmount: BigInt(s!.overpaid_amount),
    storeId: s!.store_id,
    paymentLinkId: s!.payment_link_id,
  });
  // One statement however many endpoints: this runs inside the payment's transaction.
  await tx`
    insert into webhook_deliveries (id, endpoint_id, session_event_id, payload)
    select d.id, d.endpoint_id, ${event!.id}, ${payload}
    from unnest(${endpoints.map(() => newId("msg"))}::text[], ${endpoints.map((e) => e.id)}::text[]) as d (id, endpoint_id)
  `;
}
