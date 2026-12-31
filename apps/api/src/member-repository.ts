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
  accessVersion: number;
  /** The current session started with Google a few minutes ago. */
  recentGoogle: boolean;
}

export interface NewSession {
  /** As they were when their PIN, invitation or Google credential was checked. */
  member: Member;
  method: SignInMethod;
  tokenHash: string;
  ttlSeconds: number;
  /** The device of this browser, if it has one. `newDevice` is created when it does not exist. */
  deviceHash: string | null;
  newDevice: { id: string; tokenHash: string };
}

export interface MemberRepository {
  /** The member of a Google person, with the email and name that Google gives now. */
  signInWithGoogle(person: GooglePerson): Promise<Member | null>;
  /** Creates the account and its owner together. Null, and nothing created, when the person already has one. */
  createOwner(input: { accountId: string; accountName: string; memberId: string; person: GooglePerson }): Promise<Member | null>;
  /**
   * Starts the session and adds the person to the device, or does nothing and returns null when their access
   * changed since `member` was read. Also forgets their expired sessions.
   */
  startSession(input: NewSession): Promise<{ deviceIsNew: boolean } | null>;
  findBySession(tokenHash: string): Promise<Member | null>;
  endSession(tokenHash: string): Promise<void>;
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
  access_version: number;
  recent_google?: boolean;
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
  accessVersion: row.access_version,
  recentGoogle: row.recent_google ?? false,
});

/** What a `MemberRow` needs, from `members m join accounts a`. */
export const memberColumns = (sql: Sql) => sql`
  m.id, m.account_id, a.name as account_name, m.role, m.name, m.email, m.pin_hash is not null as has_pin, m.access_version,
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
      const { name, email } = person;
      return { id: memberId, accountId, accountName, role: "owner", name, email, storeIds: [], hasPin: false, accessVersion: 0, recentGoogle: false };
    },

    async startSession({ member, method, tokenHash, ttlSeconds, deviceHash, newDevice }) {
      return sql.begin(async (tx) => {
        // Waits for a reset or a removal in progress, and then sees its result.
        const current = await tx`
          select id from members where id = ${member.id} and access_version = ${member.accessVersion} and removed_at is null for update
        `;
        if (current.length === 0) return null;
        await tx`delete from member_sessions where member_id = ${member.id} and expires_at <= clock_timestamp()`;
        await tx`
          insert into member_sessions (token_hash, member_id, method, expires_at)
          values (${tokenHash}, ${member.id}, ${method}, clock_timestamp() + ${ttlSeconds} * interval '1 second')
        `;
        let [device] = await tx<{ id: string }[]>`select id from devices where token_hash = ${deviceHash}`;
        const deviceIsNew = !device;
        device ??= (
          await tx<{ id: string }[]>`insert into devices (id, token_hash) values (${newDevice.id}, ${newDevice.tokenHash}) returning id`
        )[0]!;
        await tx`insert into device_members (device_id, member_id) values (${device.id}, ${member.id}) on conflict do nothing`;
        return { deviceIsNew };
      });
    },

    async findBySession(tokenHash) {
      const [row] = await sql<MemberRow[]>`
        select ${memberColumns(sql)}, ms.method = 'google' and ms.created_at > clock_timestamp() - interval '10 minutes' as recent_google
        from member_sessions ms join members m on m.id = ms.member_id join accounts a on a.id = m.account_id
        where ms.token_hash = ${tokenHash} and ms.expires_at > clock_timestamp() and m.removed_at is null
      `;
      return row ? toMember(row) : null;
    },

    async endSession(tokenHash) {
      await sql`delete from member_sessions where token_hash = ${tokenHash}`;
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
