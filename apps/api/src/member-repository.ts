import type { Sql } from "postgres";
import type { GooglePerson } from "./google";

export type Role = "owner";

/** A person who works on an account. */
export interface Member {
  id: string;
  accountId: string;
  accountName: string;
  role: Role;
  name: string;
  email: string;
}

export interface MemberRepository {
  findByGoogleSub(sub: string): Promise<Member | null>;
  /** Creates the account and its owner together. Null, and nothing created, when the person already has one. */
  createOwner(input: { accountId: string; accountName: string; memberId: string; person: GooglePerson }): Promise<Member | null>;
  /** Also forgets the expired sessions of the member. */
  startSession(input: { tokenHash: string; memberId: string; ttlSeconds: number }): Promise<void>;
  findBySession(tokenHash: string): Promise<Member | null>;
  endSession(tokenHash: string): Promise<void>;
}

interface MemberRow {
  id: string;
  account_id: string;
  account_name: string;
  role: Role;
  name: string;
  email: string;
}

const toMember = (row: MemberRow): Member => ({
  id: row.id,
  accountId: row.account_id,
  accountName: row.account_name,
  role: row.role,
  name: row.name,
  email: row.email,
});

export function createMemberRepository(sql: Sql): MemberRepository {
  const columns = sql`m.id, m.account_id, a.name as account_name, m.role, m.name, m.email`;

  return {
    async findByGoogleSub(sub) {
      const [row] = await sql<MemberRow[]>`
        select ${columns} from members m join accounts a on a.id = m.account_id where m.google_sub = ${sub}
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
      return { id: memberId, accountId, accountName, role: "owner", name: person.name, email: person.email };
    },

    async startSession({ tokenHash, memberId, ttlSeconds }) {
      await sql`
        with expired as (delete from member_sessions where member_id = ${memberId} and expires_at <= clock_timestamp())
        insert into member_sessions (token_hash, member_id, expires_at)
        values (${tokenHash}, ${memberId}, clock_timestamp() + ${ttlSeconds} * interval '1 second')
      `;
    },

    async findBySession(tokenHash) {
      const [row] = await sql<MemberRow[]>`
        select ${columns} from member_sessions s join members m on m.id = s.member_id join accounts a on a.id = m.account_id
        where s.token_hash = ${tokenHash} and s.expires_at > clock_timestamp()
      `;
      return row ? toMember(row) : null;
    },

    async endSession(tokenHash) {
      await sql`delete from member_sessions where token_hash = ${tokenHash}`;
    },
  };
}
