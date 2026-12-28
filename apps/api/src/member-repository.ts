import type { Sql } from "postgres";
import type { GooglePerson } from "./google";

export type Role = "owner" | "manager" | "cashier";
export type SignInMethod = "google" | "invitation" | "pin";

/** A person who works on an account. */
export interface Member {
  id: string;
  accountId: string;
  accountName: string;
  role: Role;
  name: string;
  /** Null for a person who entered with an invitation. */
  email: string | null;
  /** The stores of a manager or a cashier. Empty for an owner, who has them all. */
  storeIds: string[];
  hasPin: boolean;
  /** How the current session started. Null outside of one. */
  method: SignInMethod | null;
}

export interface MemberRepository {
  /** The member of a Google person, with the email and name that Google gives now. */
  signInWithGoogle(person: GooglePerson): Promise<Member | null>;
  /** Creates the account and its owner together. Null, and nothing created, when the person already has one. */
  createOwner(input: { accountId: string; accountName: string; memberId: string; person: GooglePerson }): Promise<Member | null>;
  /** Also forgets the expired sessions of the member. */
  startSession(input: { tokenHash: string; memberId: string; method: SignInMethod; ttlSeconds: number }): Promise<void>;
  findBySession(tokenHash: string): Promise<Member | null>;
  endSession(tokenHash: string): Promise<void>;
  createDevice(input: { id: string; tokenHash: string; memberId: string }): Promise<void>;
  /** False when the device does not exist. */
  addToDevice(tokenHash: string, memberId: string): Promise<boolean>;
  removeFromDevice(tokenHash: string, memberId: string): Promise<void>;
  /** The people who can use their PIN on a device. */
  listOnDevice(tokenHash: string): Promise<Member[]>;
}

export interface MemberRow {
  id: string;
  account_id: string;
  account_name: string;
  role: Role;
  name: string;
  email: string | null;
  store_ids: string[];
  has_pin: boolean;
  method?: SignInMethod;
}

export const toMember = (row: MemberRow): Member => ({
  id: row.id,
  accountId: row.account_id,
  accountName: row.account_name,
  role: row.role,
  name: row.name,
  email: row.email,
  storeIds: row.store_ids,
  hasPin: row.has_pin,
  method: row.method ?? null,
});

/** What a `MemberRow` needs, from `members m join accounts a`. */
export const memberColumns = (sql: Sql) => sql`
  m.id, m.account_id, a.name as account_name, m.role, m.name, m.email, m.pin_hash is not null as has_pin,
  (select coalesce(json_agg(s.store_id order by s.store_id), '[]') from member_stores s where s.member_id = m.id) as store_ids
`;

export function createMemberRepository(sql: Sql): MemberRepository {
  return {
    async signInWithGoogle({ sub, email, name }) {
      const [row] = await sql<MemberRow[]>`
        with m as (update members set email = ${email}, name = ${name} where google_sub = ${sub} and removed_at is null returning *)
        select ${memberColumns(sql)} from m join accounts a on a.id = m.account_id
      `;
      return row ? toMember(row) : null;
    },

    async createOwner({ accountId, accountName, memberId, person }) {
      try {
        await sql.begin(async (tx) => {
          await tx`insert into accounts (id, name) values (${accountId}, ${accountName})`;
          await tx`
            insert into members (id, account_id, role, name, email, google_sub)
            values (${memberId}, ${accountId}, 'owner', ${person.name}, ${person.email}, ${person.sub})
          `;
        });
      } catch (error) {
        if ((error as { constraint_name?: string }).constraint_name === "members_google_sub_key") return null;
        throw error;
      }
      return { id: memberId, accountId, accountName, role: "owner", name: person.name, email: person.email, storeIds: [], hasPin: false, method: null };
    },

    async startSession({ tokenHash, memberId, method, ttlSeconds }) {
      await sql`
        with expired as (delete from member_sessions where member_id = ${memberId} and expires_at <= clock_timestamp())
        insert into member_sessions (token_hash, member_id, method, expires_at)
        values (${tokenHash}, ${memberId}, ${method}, clock_timestamp() + ${ttlSeconds} * interval '1 second')
      `;
    },

    async findBySession(tokenHash) {
      const [row] = await sql<MemberRow[]>`
        select ${memberColumns(sql)}, ms.method
        from member_sessions ms join members m on m.id = ms.member_id join accounts a on a.id = m.account_id
        where ms.token_hash = ${tokenHash} and ms.expires_at > clock_timestamp() and m.removed_at is null
      `;
      return row ? toMember(row) : null;
    },

    async endSession(tokenHash) {
      await sql`delete from member_sessions where token_hash = ${tokenHash}`;
    },

    async createDevice({ id, tokenHash, memberId }) {
      await sql`
        with d as (insert into devices (id, token_hash) values (${id}, ${tokenHash}) returning id)
        insert into device_members (device_id, member_id) select id, ${memberId} from d
      `;
    },

    async addToDevice(tokenHash, memberId) {
      const rows = await sql`
        insert into device_members (device_id, member_id) select id, ${memberId} from devices where token_hash = ${tokenHash}
        on conflict (device_id, member_id) do update set member_id = excluded.member_id returning device_id
      `;
      return rows.length > 0;
    },

    async removeFromDevice(tokenHash, memberId) {
      await sql`
        delete from device_members where member_id = ${memberId} and device_id = (select id from devices where token_hash = ${tokenHash})
      `;
    },

    async listOnDevice(tokenHash) {
      const rows = await sql<MemberRow[]>`
        select ${memberColumns(sql)}
        from devices d join device_members dm on dm.device_id = d.id join members m on m.id = dm.member_id join accounts a on a.id = m.account_id
        where d.token_hash = ${tokenHash} and m.pin_hash is not null and m.removed_at is null
        order by m.name, m.id
      `;
      return rows.map(toMember);
    },
  };
}
