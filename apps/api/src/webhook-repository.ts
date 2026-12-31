import { assertWebhookEndpointRoom } from "@capipay/domain";
import type { Sql } from "postgres";

export interface WebhookEndpoint {
  id: string;
  url: string;
  createdAt: Date;
}

export interface NewWebhookEndpoint {
  id: string;
  accountId: string;
  url: string;
  secret: string;
}

export interface WebhookDelivery {
  id: string;
  sessionId: string;
  type: string;
  status: "pending" | "delivered" | "failed";
  createdAt: Date;
  nextAttemptAt: Date;
  /** Oldest first. */
  attempts: { attemptedAt: string; responseStatus: number | null; error: string | null; durationMs: number }[];
}

/** How many deliveries of an endpoint the merchant can read. */
const LISTED_DELIVERIES = 50;

export interface WebhookRepository {
  /** The newest deliveries of the account's endpoint. Null for an unknown ID or another account's endpoint. */
  listDeliveries(accountId: string, endpointId: string): Promise<WebhookDelivery[] | null>;
  /** Throws `webhook_endpoint_limit` when the account is full. */
  createEndpoint(endpoint: NewWebhookEndpoint): Promise<WebhookEndpoint>;
  /** Only the account's own, without their secrets. */
  listEndpoints(accountId: string): Promise<WebhookEndpoint[]>;
  /** Also drops its deliveries. False for an unknown ID or another account's endpoint. */
  deleteEndpoint(accountId: string, id: string): Promise<boolean>;
}

interface EndpointRow {
  id: string;
  url: string;
  created_at: Date;
}

const toEndpoint = (row: EndpointRow): WebhookEndpoint => ({ id: row.id, url: row.url, createdAt: row.created_at });

export function createWebhookRepository(sql: Sql): WebhookRepository {
  return {
    async createEndpoint({ id, accountId, url, secret }) {
      return sql.begin(async (tx) => {
        // Requests of one account take turns, so two of them cannot both take the last place.
        await tx`select 1 from accounts where id = ${accountId} for no key update`;
        const [existing] = await tx<{ count: number }[]>`
          select count(*)::int as count from webhook_endpoints where account_id = ${accountId}
        `;
        assertWebhookEndpointRoom(existing!.count);
        const [row] = await tx<EndpointRow[]>`
          insert into webhook_endpoints (id, account_id, url, secret) values (${id}, ${accountId}, ${url}, ${secret})
          returning id, url, created_at
        `;
        return toEndpoint(row!);
      });
    },

    async listDeliveries(accountId, endpointId) {
      const [endpoint] = await sql`select 1 from webhook_endpoints where id = ${endpointId} and account_id = ${accountId}`;
      if (!endpoint) return null;
      const rows = await sql<
        {
          id: string;
          session_id: string;
          payload: string;
          status: WebhookDelivery["status"];
          created_at: Date;
          next_attempt_at: Date;
          attempts: string;
        }[]
      >`
        select d.id, s.session_id, d.payload, d.status, d.created_at, d.next_attempt_at,
          (select coalesce(json_agg(json_build_object('attemptedAt', a.attempted_at, 'responseStatus', a.response_status,
             'error', a.error, 'durationMs', a.duration_ms) order by a.id), '[]')::text
           from webhook_delivery_attempts a where a.delivery_id = d.id) as attempts
        from webhook_deliveries d join session_events s on s.id = d.session_event_id
        where d.endpoint_id = ${endpointId}
        order by d.session_event_id desc limit ${LISTED_DELIVERIES}
      `;
      return rows.map((row) => ({
        id: row.id,
        sessionId: row.session_id,
        type: (JSON.parse(row.payload) as { type: string }).type,
        status: row.status,
        createdAt: row.created_at,
        nextAttemptAt: row.next_attempt_at,
        attempts: JSON.parse(row.attempts) as WebhookDelivery["attempts"],
      }));
    },

    async listEndpoints(accountId) {
      const rows = await sql<EndpointRow[]>`
        select id, url, created_at from webhook_endpoints where account_id = ${accountId} order by created_at, id
      `;
      return rows.map(toEndpoint);
    },

    async deleteEndpoint(accountId, id) {
      const rows = await sql`delete from webhook_endpoints where id = ${id} and account_id = ${accountId} returning id`;
      return rows.length > 0;
    },
  };
}
