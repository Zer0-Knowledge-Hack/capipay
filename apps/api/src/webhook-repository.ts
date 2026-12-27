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

export interface WebhookRepository {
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
