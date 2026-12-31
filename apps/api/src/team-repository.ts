import type { Sql } from "postgres";
import { memberColumns, toMember, type Member, type MemberRow } from "./member-repository";

export type InvitedRole = "manager" | "cashier";

export interface Invitation {
  id: string;
  accountName: string;
  memberId: string;
  role: InvitedRole;
  name: string;
  storeIds: string[];
  expiresAt: Date;
}

interface NewToken {
  id: string;
  tokenHash: string;
  ttlSeconds: number;
}

export interface TeamRepository {
  listMembers(accountId: string): Promise<Member[]>;
  /** Only the ones that still work. */
  listInvitations(accountId: string): Promise<Invitation[]>;
  /** Null when a store is not of the account. `storeIds` has no repeats. */
  invite(input: NewToken & { accountId: string; memberId: string; role: InvitedRole; name: string; storeIds: string[] }): Promise<Invitation | null>;
  cancelInvitation(accountId: string, id: string): Promise<boolean>;
  findInvitation(tokenHash: string): Promise<Invitation | null>;
  /** Whose invitation it is, even when it was already accepted. */
  invitedMemberId(tokenHash: string): Promise<string | null>;
  /** Uses the invitation up and gives the person their PIN. Null when it no longer works. */
  accept(tokenHash: string, pinHash: string): Promise<Member | null>;
  /** The person who accepted the invitation a moment ago, in case the answer never reached them. */
  justAccepted(tokenHash: string): Promise<Member | null>;
  /** Ends the person's access everywhere and invites them again. Null for the owner or an unknown person. */
  resetAccess(input: NewToken & { accountId: string; memberId: string }): Promise<Invitation | null>;
  /** False for the owner or an unknown person. */
  remove(accountId: string, memberId: string): Promise<boolean>;
  /** Also ends their other sessions. False, and nothing changed, when their access changed since `member` was read. */
  setPin(member: Member, pinHash: string, keepSessionHash: string): Promise<boolean>;
  /**
   * Counts a try before its PIN is compared, so tries that arrive together cannot pass the limit.
   * Null when the PIN is locked or there is none.
   */
  takePinTry(memberId: string, limit: number, lockSeconds: number): Promise<string | null>;
  clearPinTries(memberId: string): Promise<void>;
}

interface InvitationRow {
  id: string;
  account_name: string;
  member_id: string;
  role: InvitedRole;
  name: string;
  store_ids: string[];
  expires_at: Date;
}

const toInvitation = (row: InvitationRow): Invitation => ({
  id: row.id,
  accountName: row.account_name,
  memberId: row.member_id,
  role: row.role,
  name: row.name,
  storeIds: row.store_ids,
  expiresAt: row.expires_at,
});

export function createTeamRepository(sql: Sql): TeamRepository {
  const invitations = sql`select i.*, a.name as account_name from member_invitations i join accounts a on a.id = i.account_id`;

  async function insertInvitation(
    db: Sql,
    i: NewToken & { accountId: string; memberId: string; role: InvitedRole; name: string; storeIds: string[] },
  ): Promise<Invitation> {
    const [row] = await db<InvitationRow[]>`
      with i as (
        insert into member_invitations (id, account_id, member_id, role, name, store_ids, token_hash, expires_at)
        values (${i.id}, ${i.accountId}, ${i.memberId}, ${i.role}, ${i.name}, ${db.json(i.storeIds)}, ${i.tokenHash},
          clock_timestamp() + ${i.ttlSeconds} * interval '1 second')
        returning *
      )
      select i.*, a.name as account_name from i join accounts a on a.id = i.account_id
    `;
    return toInvitation(row!);
  }

  async function endAccess(db: Sql, memberId: string): Promise<void> {
    await db`delete from member_sessions where member_id = ${memberId}`;
    await db`delete from device_members where member_id = ${memberId}`;
    await db`delete from member_invitations where member_id = ${memberId}`;
  }

  return {
    async listMembers(accountId) {
      const rows = await sql<MemberRow[]>`
        select ${memberColumns(sql)} from members m join accounts a on a.id = m.account_id
        where m.account_id = ${accountId} and m.removed_at is null order by m.created_at, m.id
      `;
      return rows.map(toMember);
    },

    async listInvitations(accountId) {
      const rows = await sql<InvitationRow[]>`
        ${invitations} where i.account_id = ${accountId} and i.accepted_at is null and i.expires_at > clock_timestamp() order by i.created_at, i.id
      `;
      return rows.map(toInvitation);
    },

    async invite(input) {
      const [found] = await sql<{ n: number }[]>`
        select count(*)::int as n from stores where account_id = ${input.accountId} and id in ${sql(input.storeIds)}
      `;
      return found!.n === input.storeIds.length ? insertInvitation(sql, input) : null;
    },

    async cancelInvitation(accountId, id) {
      return (await sql`delete from member_invitations where id = ${id} and account_id = ${accountId} and accepted_at is null`).count > 0;
    },

    async findInvitation(tokenHash) {
      const [row] = await sql<
        InvitationRow[]
      >`${invitations} where i.token_hash = ${tokenHash} and i.accepted_at is null and i.expires_at > clock_timestamp()`;
      return row ? toInvitation(row) : null;
    },

    async invitedMemberId(tokenHash) {
      const [row] = await sql<{ member_id: string }[]>`select member_id from member_invitations where token_hash = ${tokenHash}`;
      return row?.member_id ?? null;
    },

    async accept(tokenHash, pinHash) {
      return sql.begin(async (tx) => {
        const db = tx as unknown as Sql;
        // The person first and the invitation second, the same order as a reset or a removal: they never wait for each other.
        await db`select id from members where id = (select member_id from member_invitations where token_hash = ${tokenHash}) for update`;
        const [used] = await db<(InvitationRow & { account_id: string })[]>`
          update member_invitations set accepted_at = clock_timestamp()
          where token_hash = ${tokenHash} and accepted_at is null and expires_at > clock_timestamp() returning *
        `;
        if (!used) return null;
        const saved = await db`
          insert into members (id, account_id, role, name, pin_hash)
          values (${used.member_id}, ${used.account_id}, ${used.role}, ${used.name}, ${pinHash})
          on conflict (id) do update set pin_hash = excluded.pin_hash, pin_failures = 0, pin_locked_until = null
          where members.removed_at is null
          returning id
        `;
        if (saved.length === 0) return null;
        for (const storeId of used.store_ids) {
          await db`insert into member_stores (member_id, store_id) values (${used.member_id}, ${storeId}) on conflict do nothing`;
        }
        const [row] = await db<MemberRow[]>`
          select ${memberColumns(db)} from members m join accounts a on a.id = m.account_id where m.id = ${used.member_id}
        `;
        return toMember(row!);
      });
    },

    async justAccepted(tokenHash) {
      const [row] = await sql<MemberRow[]>`
        select ${memberColumns(sql)}
        from member_invitations i join members m on m.id = i.member_id join accounts a on a.id = m.account_id
        where i.token_hash = ${tokenHash} and i.accepted_at > clock_timestamp() - interval '10 minutes' and m.removed_at is null
      `;
      return row ? toMember(row) : null;
    },

    async resetAccess({ accountId, memberId, ...token }) {
      return sql.begin(async (tx) => {
        const db = tx as unknown as Sql;
        const [row] = await db<MemberRow[]>`
          with m as (
            update members set pin_hash = null, access_version = access_version + 1
            where id = ${memberId} and account_id = ${accountId} and role <> 'owner' and removed_at is null returning *
          )
          select ${memberColumns(db)} from m join accounts a on a.id = m.account_id
        `;
        if (!row) return null;
        await endAccess(db, memberId);
        const role = row.role as InvitedRole;
        return insertInvitation(db, { ...token, accountId, memberId, role, name: row.name, storeIds: row.store_ids });
      });
    },

    async remove(accountId, memberId) {
      return sql.begin(async (tx) => {
        const db = tx as unknown as Sql;
        const removed = await db`
          update members set removed_at = clock_timestamp(), pin_hash = null, access_version = access_version + 1
          where id = ${memberId} and account_id = ${accountId} and role <> 'owner' and removed_at is null
        `;
        if (removed.count === 0) return false;
        await endAccess(db, memberId);
        return true;
      });
    },

    async setPin(member, pinHash, keepSessionHash) {
      return sql.begin(async (tx) => {
        const changed = await tx`
          update members set pin_hash = ${pinHash}, pin_failures = 0, pin_locked_until = null, access_version = access_version + 1
          where id = ${member.id} and access_version = ${member.accessVersion} and removed_at is null
        `;
        if (changed.count === 0) return false;
        await tx`delete from member_sessions where member_id = ${member.id} and token_hash <> ${keepSessionHash}`;
        return true;
      });
    },

    async takePinTry(memberId, limit, lockSeconds) {
      // A lock that has passed starts the count again.
      const [row] = await sql<{ pin_hash: string }[]>`
        update members set
          pin_failures = case when pin_locked_until is null then pin_failures + 1 else 1 end,
          pin_locked_until = case when pin_locked_until is null and pin_failures + 1 >= ${limit}
            then clock_timestamp() + ${lockSeconds} * interval '1 second' end
        where id = ${memberId} and removed_at is null and pin_hash is not null
          and (pin_locked_until is null or pin_locked_until <= clock_timestamp())
        returning pin_hash
      `;
      return row?.pin_hash ?? null;
    },

    async clearPinTries(memberId) {
      await sql`update members set pin_failures = 0, pin_locked_until = null where id = ${memberId}`;
    },
  };
}
