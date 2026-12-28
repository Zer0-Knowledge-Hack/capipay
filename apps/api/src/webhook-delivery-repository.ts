import type { WebhookAttemptResult, WebhookRequest, WebhookResponse } from "@capipay/domain";
import type { Sql } from "postgres";

/** How many deliveries of one endpoint may be queued at once, so a slow one leaves room for the others. */
export const MAX_IN_FLIGHT_PER_ENDPOINT = 5;
/** A queued delivery with no result after this is queued again. */
const QUEUE_LEASE_SECONDS = 300;
/** Longer than an attempt can last. */
const CLAIM_LEASE_SECONDS = 60;

export interface ClaimedDelivery extends WebhookRequest {
  /** Attempts already recorded. */
  attempts: number;
  /** Identifies this claim: when it ends, as text, because a `Date` would drop the microseconds. */
  token: string;
}

/** Sending state of the webhook deliveries. */
export interface WebhookDeliveryRepository {
  /** Marks up to `limit` due deliveries as queued and returns their IDs. */
  takeDue(limit: number): Promise<string[]>;
  /** Takes a due delivery to send it. Null when it is not due, already being sent, finished or gone. */
  claim(id: string): Promise<ClaimedDelivery | null>;
  /**
   * Stores an attempt and what it leaves the delivery in. False, storing nothing, when the delivery is gone or the
   * claim is no longer its current one: another attempt took it, or it was sent again.
   */
  record(claim: ClaimedDelivery, response: WebhookResponse, result: WebhookAttemptResult, durationMs: number): Promise<boolean>;
}

export function createWebhookDeliveryRepository(sql: Sql): WebhookDeliveryRepository {
  return {
    async takeDue(limit) {
      // Each endpoint gets its free places, and every first place comes before any second one.
      const rows = await sql<{ id: string }[]>`
        with due as (
          select id, endpoint_id, next_attempt_at, coalesce(queued_until > clock_timestamp(), false) as queued
          from webhook_deliveries where status = 'pending' and next_attempt_at <= clock_timestamp()
        ), ranked as (
          select id, next_attempt_at, queued,
            row_number() over (partition by endpoint_id, queued order by next_attempt_at, id) as place,
            count(*) filter (where queued) over (partition by endpoint_id) as in_flight
          from due
        )
        update webhook_deliveries
        set queued_until = clock_timestamp() + make_interval(secs => ${QUEUE_LEASE_SECONDS})
        where id in (
          select id from ranked where not queued and place <= ${MAX_IN_FLIGHT_PER_ENDPOINT} - in_flight
          order by place, next_attempt_at, id limit ${limit}
        )
        returning id
      `;
      return rows.map((row) => row.id);
    },

    async claim(id) {
      const [row] = await sql<Omit<ClaimedDelivery, "messageId">[]>`
        update webhook_deliveries d
        set claimed_until = clock_timestamp() + make_interval(secs => ${CLAIM_LEASE_SECONDS})
        from webhook_endpoints e
        where d.id = ${id} and e.id = d.endpoint_id and d.status = 'pending' and d.next_attempt_at <= clock_timestamp()
          and (d.claimed_until is null or d.claimed_until <= clock_timestamp())
        returning e.url, e.secret, d.payload, d.attempts, extract(epoch from d.claimed_until)::text as token
      `;
      return row ? { messageId: id, ...row } : null;
    },

    async record(claim, response, result, durationMs) {
      const delayMs = result.status === "pending" ? result.delayMs : 0;
      return sql.begin(async (tx) => {
        const [row] = await tx`
          update webhook_deliveries
          set status = ${result.status}, attempts = attempts + 1, claimed_until = null, queued_until = null,
            next_attempt_at = clock_timestamp() + make_interval(secs => ${delayMs / 1000})
          where id = ${claim.messageId} and status = 'pending' and extract(epoch from claimed_until)::text = ${claim.token}
          returning id
        `;
        if (!row) return false;
        await tx`
          insert into webhook_delivery_attempts (delivery_id, response_status, error, duration_ms)
          values (${claim.messageId}, ${response.responseStatus}, ${response.error}, ${durationMs})
        `;
        return true;
      });
    },
  };
}
