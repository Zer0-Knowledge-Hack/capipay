import { assertApiKeyRevocable, assertApiKeyRoom, type ApiKeyScope } from "@capipay/domain";
import type { Sql, TransactionSql } from "postgres";

export interface ApiKey {
  id: string;
  name: string;
  scope: ApiKeyScope;
  createdAt: Date;
  revokedAt: Date | null;
}

/** The key that makes a request, and its account. */
export interface KeyActor {
  accountId: string;
  keyId: string;
}

/**
 * Both writes answer `actor_revoked`, and change nothing, when the acting key was revoked after it passed the
 * authentication: a stolen key must not leave another one behind.
 */
export interface ApiKeyRepository {
  /** Throws `api_key_limit` when the account is full. */
  createKey(actor: KeyActor, key: { id: string; name: string; scope: ApiKeyScope; keyHash: string }): Promise<ApiKey | "actor_revoked">;
  /** The account's keys, revoked ones included, oldest first. Never their hashes. */
  listKeys(accountId: string): Promise<ApiKey[]>;
  /**
   * Idempotent: a key already revoked is returned unchanged. Null for an unknown ID or another account's key.
   * Throws `last_owner_key` for the only active owner key.
   */
  revokeKey(actor: KeyActor, id: string): Promise<ApiKey | "actor_revoked" | null>;
}

interface ApiKeyRow {
  id: string;
  name: string;
  scope: ApiKeyScope;
  created_at: Date;
  revoked_at: Date | null;
}

const toApiKey = (row: ApiKeyRow): ApiKey => ({
  id: row.id,
  name: row.name,
  scope: row.scope,
  createdAt: row.created_at,
  revokedAt: row.revoked_at,
});

/** The account's active keys. Changes to the keys of one account take turns, so what this returns stays true. */
async function lockActiveKeys(tx: TransactionSql, accountId: string): Promise<{ id: string; scope: ApiKeyScope }[]> {
  await tx`select 1 from accounts where id = ${accountId} for no key update`;
  // Its own statement, after the lock: it sees what the request that had the lock before wrote.
  return tx<{ id: string; scope: ApiKeyScope }[]>`
    select id, scope from api_keys where account_id = ${accountId} and revoked_at is null
  `;
}

export function createApiKeyRepository(sql: Sql): ApiKeyRepository {
  return {
    async createKey(actor, { id, name, scope, keyHash }) {
      return sql.begin(async (tx) => {
        const active = await lockActiveKeys(tx, actor.accountId);
        if (!active.some((key) => key.id === actor.keyId)) return "actor_revoked" as const;
        assertApiKeyRoom(active.length);
        const [row] = await tx<ApiKeyRow[]>`
          insert into api_keys (id, account_id, name, scope, key_hash) values (${id}, ${actor.accountId}, ${name}, ${scope}, ${keyHash})
          returning id, name, scope, created_at, revoked_at
        `;
        return toApiKey(row!);
      });
    },

    async listKeys(accountId) {
      const rows = await sql<ApiKeyRow[]>`
        select id, name, scope, created_at, revoked_at from api_keys where account_id = ${accountId} order by created_at, id
      `;
      return rows.map(toApiKey);
    },

    async revokeKey(actor, id) {
      return sql.begin(async (tx) => {
        const active = await lockActiveKeys(tx, actor.accountId);
        if (!active.some((key) => key.id === actor.keyId)) return "actor_revoked" as const;
        const target = active.find((key) => key.id === id);
        if (target) assertApiKeyRevocable(target.scope, active.filter((key) => key.scope === "owner").length);
        const [row] = await tx<ApiKeyRow[]>`
          update api_keys set revoked_at = coalesce(revoked_at, clock_timestamp())
          where id = ${id} and account_id = ${actor.accountId}
          returning id, name, scope, created_at, revoked_at
        `;
        return row ? toApiKey(row) : null;
      });
    },
  };
}
