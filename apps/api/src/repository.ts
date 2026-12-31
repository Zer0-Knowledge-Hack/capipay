import type { NetworkId, PayoutDestination } from "@capipay/domain";
import type { Sql } from "postgres";
import type { ActiveApiKey } from "./app";

export interface Account {
  id: string;
  name: string;
  /** Where the merchant is paid out on each network it has set up. */
  payoutDestinations: Partial<Record<NetworkId, PayoutDestination>>;
  /** The sales settled in this calendar month (UTC), before fees. */
  collectedThisMonth: bigint;
  createdAt: Date;
}

export interface Store {
  id: string;
  accountId: string;
  name: string;
  country: string | null;
  /** What its buyers read in the public shop. Empty: nothing. */
  description: string;
  /** Used for a sale that names no store. One per account. */
  isDefault: boolean;
  /** Anybody with its address can see what it sells and buy. */
  shopEnabled: boolean;
  createdAt: Date;
}

/** The storage the HTTP routes need. Postgres here; a fake would do in unit tests. */
export interface Repository {
  createAccount(input: { id: string; name: string; apiKeyId: string; keyHash: string }): Promise<Account>;
  /** Null for an unknown or revoked key. */
  findApiKeyByHash(keyHash: string): Promise<ActiveApiKey | null>;
  getAccount(id: string): Promise<Account | null>;
  /** Sets or replaces the destination on one network. Null when the account does not exist. */
  setPayoutDestination(accountId: string, network: NetworkId, destination: PayoutDestination): Promise<Account | null>;
  createStore(input: { id: string; accountId: string; name: string; country: string | null }): Promise<Store>;
  /** Changes only what is given. Null when the account has no such store. */
  updateStore(
    accountId: string,
    id: string,
    changes: { name?: string | undefined; country?: string | null | undefined; description?: string | undefined; shopEnabled?: boolean | undefined },
  ): Promise<Store | null>;
  /** The default store first, then the oldest. */
  listStores(accountId: string): Promise<Store[]>;
}

interface AccountRow {
  id: string;
  name: string;
  collected: string;
  created_at: Date;
}

interface PayoutRow {
  network: NetworkId;
  address: string;
  memo_type: "id" | "text" | null;
  memo: string | null;
}

interface StoreRow {
  id: string;
  account_id: string;
  name: string;
  country: string | null;
  description: string;
  is_default: boolean;
  shop_enabled: boolean;
  created_at: Date;
}

function toAccount(row: AccountRow, payouts: PayoutRow[]): Account {
  const payoutDestinations: Account["payoutDestinations"] = {};
  for (const p of payouts) {
    const memo = p.memo_type !== null && p.memo !== null ? { type: p.memo_type, value: p.memo } : null;
    payoutDestinations[p.network] = { address: p.address, memo };
  }
  return {
    id: row.id,
    name: row.name,
    payoutDestinations,
    collectedThisMonth: BigInt(row.collected),
    createdAt: row.created_at,
  };
}

const toStore = (row: StoreRow): Store => ({
  id: row.id,
  accountId: row.account_id,
  name: row.name,
  country: row.country,
  description: row.description,
  isDefault: row.is_default,
  shopEnabled: row.shop_enabled,
  createdAt: row.created_at,
});

export function createRepository(sql: Sql): Repository {
  async function getAccount(id: string): Promise<Account | null> {
    const [row] = await sql<AccountRow[]>`
      select *, (
        select coalesce(sum(gross), 0) from payouts
        where account_id = ${id} and created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
      ) as collected
      from accounts where id = ${id}
    `;
    if (!row) return null;
    return toAccount(row, await sql<PayoutRow[]>`select network, address, memo_type, memo from payout_destinations where account_id = ${id}`);
  }

  return {
    async createAccount({ id, name, apiKeyId, keyHash }) {
      return sql.begin(async (tx) => {
        const [row] = await tx<AccountRow[]>`insert into accounts (id, name) values (${id}, ${name}) returning *, 0 as collected`;
        await tx`insert into api_keys (id, account_id, name, scope, key_hash) values (${apiKeyId}, ${id}, 'Initial key', 'owner', ${keyHash})`;
        return toAccount(row!, []);
      });
    },

    async findApiKeyByHash(keyHash) {
      const [row] = await sql<ActiveApiKey[]>`
        select id, account_id as "accountId", scope from api_keys where key_hash = ${keyHash} and revoked_at is null
      `;
      return row ?? null;
    },

    getAccount,

    async setPayoutDestination(accountId, network, { address, memo }) {
      await sql`
        insert into payout_destinations (account_id, network, address, memo_type, memo)
        select id, ${network}, ${address}, ${memo?.type ?? null}, ${memo?.value ?? null} from accounts where id = ${accountId}
        on conflict (account_id, network) do update
        set address = excluded.address, memo_type = excluded.memo_type, memo = excluded.memo, updated_at = clock_timestamp()
      `;
      return getAccount(accountId);
    },

    async createStore({ id, accountId, name, country }) {
      const [row] = await sql<StoreRow[]>`
        insert into stores (id, account_id, name, country) values (${id}, ${accountId}, ${name}, ${country}) returning *
      `;
      return toStore(row!);
    },

    async updateStore(accountId, id, { name, country, description, shopEnabled }) {
      const [row] = await sql<StoreRow[]>`
        update stores set
          name = coalesce(${name ?? null}, name),
          country = case when ${country !== undefined} then ${country ?? null} else country end,
          description = coalesce(${description ?? null}, description),
          shop_enabled = coalesce(${shopEnabled ?? null}, shop_enabled)
        where id = ${id} and account_id = ${accountId} returning *
      `;
      return row ? toStore(row) : null;
    },

    async listStores(accountId) {
      const rows = await sql<StoreRow[]>`
        select * from stores where account_id = ${accountId} order by is_default desc, created_at, id
      `;
      return rows.map(toStore);
    },
  };
}
