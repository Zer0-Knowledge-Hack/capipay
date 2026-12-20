import type { PayoutDestination } from "@capipay/domain";
import type { Sql } from "postgres";

export interface Account {
  id: string;
  name: string;
  payoutDestination: PayoutDestination | null;
  createdAt: Date;
}

export interface Store {
  id: string;
  accountId: string;
  name: string;
  createdAt: Date;
}

/** The storage the HTTP routes need. Postgres here; a fake would do in unit tests. */
export interface Repository {
  createAccount(input: { id: string; name: string; apiKeyId: string; keyHash: string }): Promise<Account>;
  findAccountIdByKeyHash(keyHash: string): Promise<string | null>;
  getAccount(id: string): Promise<Account | null>;
  setPayoutDestination(accountId: string, destination: PayoutDestination): Promise<Account | null>;
  createStore(input: { id: string; accountId: string; name: string }): Promise<Store>;
  listStores(accountId: string): Promise<Store[]>;
}

interface AccountRow {
  id: string;
  name: string;
  payout_address: string | null;
  payout_memo_type: "id" | "text" | null;
  payout_memo: string | null;
  created_at: Date;
}

interface StoreRow {
  id: string;
  account_id: string;
  name: string;
  created_at: Date;
}

function toAccount(row: AccountRow): Account {
  const memo = row.payout_memo_type && row.payout_memo !== null ? { type: row.payout_memo_type, value: row.payout_memo } : null;
  return {
    id: row.id,
    name: row.name,
    payoutDestination: row.payout_address === null ? null : { address: row.payout_address, memo },
    createdAt: row.created_at,
  };
}

const toStore = (row: StoreRow): Store => ({ id: row.id, accountId: row.account_id, name: row.name, createdAt: row.created_at });

export function createRepository(sql: Sql): Repository {
  return {
    async createAccount({ id, name, apiKeyId, keyHash }) {
      return sql.begin(async (tx) => {
        const [row] = await tx<AccountRow[]>`insert into accounts (id, name) values (${id}, ${name}) returning *`;
        await tx`insert into api_keys (id, account_id, key_hash) values (${apiKeyId}, ${id}, ${keyHash})`;
        return toAccount(row!);
      });
    },

    async findAccountIdByKeyHash(keyHash) {
      const [row] = await sql<{ account_id: string }[]>`
        select account_id from api_keys where key_hash = ${keyHash} and revoked_at is null
      `;
      return row?.account_id ?? null;
    },

    async getAccount(id) {
      const [row] = await sql<AccountRow[]>`select * from accounts where id = ${id}`;
      return row ? toAccount(row) : null;
    },

    async setPayoutDestination(accountId, { address, memo }) {
      const [row] = await sql<AccountRow[]>`
        update accounts
        set payout_address = ${address}, payout_memo_type = ${memo?.type ?? null}, payout_memo = ${memo?.value ?? null}
        where id = ${accountId}
        returning *
      `;
      return row ? toAccount(row) : null;
    },

    async createStore({ id, accountId, name }) {
      const [row] = await sql<StoreRow[]>`
        insert into stores (id, account_id, name) values (${id}, ${accountId}, ${name}) returning *
      `;
      return toStore(row!);
    },

    async listStores(accountId) {
      const rows = await sql<StoreRow[]>`
        select * from stores where account_id = ${accountId} order by created_at, id
      `;
      return rows.map(toStore);
    },
  };
}
