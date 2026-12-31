import type { SessionStatus } from "@capipay/domain";
import type { Sql } from "postgres";
import type { SessionEvent, SessionItem } from "./session-repository";

/** Days as `YYYY-MM-DD`, both included, in the time zone `tz`. */
export interface Period {
  from: string;
  to: string;
  tz: string;
}

export interface SaleFilter extends Period {
  /** Null: every store. */
  storeIds: string[] | null;
  country: string | null;
  memberId: string | null;
}

export interface Totals {
  collected: bigint;
  fees: bigint;
  sales: number;
}
export interface Group {
  id: string | null;
  name: string | null;
  collected: bigint;
  sales: number;
}
export interface Report {
  previousPeriod: { from: string; to: string };
  totals: Totals;
  previousTotals: Totals;
  byDay: { date: string; collected: bigint; sales: number }[];
  byBusiness: Group[];
  byStore: Group[];
  byCountry: Group[];
  byMember: Group[];
  topProducts: { id: string; name: string; quantity: number; collected: bigint }[];
}

export interface Sale {
  id: string;
  createdAt: Date;
  status: SessionStatus;
  storeId: string;
  storeName: string;
  memberName: string | null;
  items: SessionItem[] | null;
  amount: bigint;
  paidTotal: bigint;
  /** Null until it is settled. */
  fee: bigint | null;
  net: bigint | null;
  payoutStatus: "pending" | "confirmed" | null;
  payoutHash: string | null;
}

export interface SaleDetail {
  sale: Sale;
  events: Omit<SessionEvent, "id">[];
  payments: { amount: bigint; transactionHash: string; at: Date }[];
  payouts: { gross: bigint; fee: bigint; net: bigint; status: string; transactionHash: string | null; confirmedAt: Date | null }[];
}

export interface Brand {
  brand: { name: string } | null;
  franchises: { id: string; name: string; since: Date }[];
}

export interface ReportRepository {
  report(accountIds: string[], filter: SaleFilter): Promise<Report>;
  /** The newest first, after the sale `cursor`. */
  listSales(accountId: string, filter: SaleFilter & { status: SessionStatus | null; cursor: string | null; limit: number }): Promise<Sale[]>;
  getSale(accountId: string, id: string, only: { storeIds: string[] | null; memberId: string | null }): Promise<SaleDetail | null>;
  getBrand(accountId: string): Promise<Brand>;
  createBrandInvitation(brandId: string, tokenHash: string, ttlSeconds: number): Promise<Date>;
  /** One that `accountId` can use, or already used. */
  findBrandInvitation(accountId: string, tokenHash: string): Promise<{ accountId: string; name: string } | null>;
  /** Uses the invitation up. The same business can repeat it. */
  joinBrand(accountId: string, tokenHash: string): Promise<"joined" | "gone" | "already">;
  /** Ends the link of a franchise. With `brandId`, only if it is one of that brand. */
  leaveBrand(accountId: string, brandId?: string): Promise<boolean>;
}

type Json<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] };
interface ReportRow {
  previous_from: string;
  previous_to: string;
  totals: Json<Totals>;
  previous_totals: Json<Totals>;
  by_day: Json<Report["byDay"][number]>[];
  by_business: Json<Group>[];
  by_store: Json<Group>[];
  by_country: Json<Group>[];
  by_member: Json<Group>[];
  top_products: Json<Report["topProducts"][number]>[];
}

const collected = <T extends { collected: string }>(row: T) => ({ ...row, collected: BigInt(row.collected) });
const toTotals = (row: Json<Totals>): Totals => ({ collected: BigInt(row.collected), fees: BigInt(row.fees), sales: row.sales });

interface SaleRow {
  id: string;
  created_at: Date;
  status: SessionStatus;
  store_id: string;
  store_name: string;
  member_name: string | null;
  items: SessionItem[] | null;
  amount: string;
  paid_total: string;
  fee: string | null;
  net: string | null;
  confirmed: boolean | null;
  payout_hash: string | null;
}

const toSale = (row: SaleRow): Sale => ({
  id: row.id,
  createdAt: row.created_at,
  status: row.status,
  storeId: row.store_id,
  storeName: row.store_name,
  memberName: row.member_name,
  items: row.items,
  amount: BigInt(row.amount),
  paidTotal: BigInt(row.paid_total),
  fee: row.fee === null ? null : BigInt(row.fee),
  net: row.net === null ? null : BigInt(row.net),
  payoutStatus: row.confirmed === null ? null : row.confirmed ? "confirmed" : "pending",
  payoutHash: row.payout_hash,
});

export function createReportRepository(sql: Sql): ReportRepository {
  const among = (values: string[]) => sql`(select json_array_elements_text(${JSON.stringify(values)}::text::json))`;
  /** The first moment of a day where the merchant is. */
  const startOf = (day: ReturnType<Sql>, tz: string) => sql`((${day})::timestamp at time zone ${tz}::text)`;
  /** Filters over the session `c` and its store `s`. */
  const matching = ({ storeIds, country, memberId }: Pick<SaleFilter, "storeIds" | "country" | "memberId">) => sql`
    ${storeIds === null ? sql`true` : sql`c.store_id in ${among(storeIds)}`}
    and ${country === null ? sql`true` : sql`s.country = ${country}`}
    and ${memberId === null ? sql`true` : sql`c.created_by = ${memberId}`}
  `;
  const groupBy = (id: ReturnType<Sql>, name: ReturnType<Sql>) => sql`(
    select coalesce(json_agg(json_build_object('id', id, 'name', name, 'collected', gross::text, 'sales', sales) order by gross desc, id), '[]')
    from (select ${id} as id, ${name} as name, sum(gross) as gross, count(distinct session_id)::integer as sales from cur group by 1, 2) g
  )`;
  const totals = (from: ReturnType<Sql>) => sql`(
    select json_build_object('collected', coalesce(sum(gross), 0)::text, 'fees', coalesce(sum(fee), 0)::text, 'sales', count(distinct session_id)) from ${from}
  )`;

  const saleColumns = sql`
    c.id, c.created_at, c.status, c.store_id, s.name as store_name, m.name as member_name, c.items, c.amount, c.paid_total, p.fee, p.net, p.confirmed, p.payout_hash
  `;
  /** A session with its names and what its payouts add up to. */
  const saleSource = sql`
    checkout_sessions c join stores s on s.id = c.store_id left join members m on m.id = c.created_by
    left join lateral (
      select sum(fee) as fee, sum(net) as net, bool_and(status = 'confirmed') as confirmed,
        (select a.transaction_hash from payout_attempts a join payouts q on q.id = a.payout_id
         where q.session_id = c.id and a.outcome = 'confirmed' order by a.created_at limit 1) as payout_hash
      from payouts where session_id = c.id
    ) p on true
  `;

  return {
    async report(accountIds, filter) {
      const { from, to, tz } = filter;
      const [row] = await sql<ReportRow[]>`
        with dates as (
          select ${from}::text::date as first, ${to}::text::date as last,
            ${from}::text::date - (${to}::text::date - ${from}::text::date + 1) as previous
        ), sales as materialized (
          select p.session_id, p.gross, p.fee, (p.created_at at time zone ${tz}::text)::date as day, p.account_id, a.name as business,
            c.store_id, s.name as store, s.country, c.created_by, m.name as member, c.items
          from dates, payouts p join checkout_sessions c on c.id = p.session_id join stores s on s.id = c.store_id
            join accounts a on a.id = p.account_id left join members m on m.id = c.created_by
          where p.account_id in ${among(accountIds)}
            and p.created_at >= ${startOf(sql`dates.previous`, tz)} and p.created_at < ${startOf(sql`dates.last + 1`, tz)}
            and ${matching(filter)}
        ), cur as (select sales.* from sales, dates where day >= first)
        select previous::text as previous_from, (first - 1)::text as previous_to,
          ${totals(sql`cur`)} as totals,
          ${totals(sql`sales where day < first`)} as previous_totals,
          (select json_agg(json_build_object('date', d::date::text, 'collected', coalesce(x.gross, 0)::text, 'sales', coalesce(x.sales, 0)) order by d)
           from generate_series(first::timestamp, last::timestamp, interval '1 day') d
           left join (select day, sum(gross) as gross, count(distinct session_id)::integer as sales from cur group by day) x on x.day = d::date) as by_day,
          ${groupBy(sql`account_id`, sql`business`)} as by_business,
          ${groupBy(sql`store_id`, sql`store`)} as by_store,
          ${groupBy(sql`country`, sql`null::text`)} as by_country,
          ${groupBy(sql`created_by`, sql`member`)} as by_member,
          (select coalesce(json_agg(json_build_object('id', id, 'name', name, 'quantity', quantity, 'collected', amount::text) order by amount desc, id), '[]')
           from (
             select i ->> 'product_id' as id, max(i ->> 'name') as name, sum((i ->> 'quantity')::integer)::integer as quantity,
               sum((i ->> 'unit_price')::bigint * (i ->> 'quantity')::integer) as amount
             from (select distinct on (session_id) session_id, items from cur where items is not null) one, jsonb_array_elements(one.items) i
             group by 1 order by amount desc, id limit 10
           ) t) as top_products
        from dates
      `;
      const r = row!;
      return {
        previousPeriod: { from: r.previous_from, to: r.previous_to },
        totals: toTotals(r.totals),
        previousTotals: toTotals(r.previous_totals),
        byDay: r.by_day.map(collected),
        byBusiness: r.by_business.map(collected),
        byStore: r.by_store.map(collected),
        byCountry: r.by_country.map(collected),
        byMember: r.by_member.map(collected),
        topProducts: r.top_products.map(collected),
      };
    },

    async listSales(accountId, { from, to, tz, status, cursor, limit, ...rest }) {
      const rows = await sql<SaleRow[]>`
        select ${saleColumns} from ${saleSource}
        where c.account_id = ${accountId} and ${matching(rest)}
          and c.created_at >= ${startOf(sql`${from}::text::date`, tz)} and c.created_at < ${startOf(sql`${to}::text::date + 1`, tz)}
          and ${status === null ? sql`true` : sql`c.status = ${status}`}
          and ${cursor === null ? sql`true` : sql`(c.created_at, c.id) < (select created_at, id from checkout_sessions where id = ${cursor} and account_id = ${accountId})`}
        order by c.created_at desc, c.id desc limit ${limit}
      `;
      return rows.map(toSale);
    },

    async getSale(accountId, id, only) {
      const [row] = await sql<
        (SaleRow & {
          events: { from: SessionStatus | null; to: SessionStatus; at: string }[];
          payments: { amount: string; hash: string; at: string }[];
          payouts: { gross: string; fee: string; net: string; status: string; hash: string | null; confirmed_at: string | null }[];
        })[]
      >`
        select ${saleColumns},
          (select coalesce(json_agg(json_build_object('from', e.from_status, 'to', e.to_status, 'at', e.created_at) order by e.id), '[]')
           from session_events e where e.session_id = c.id) as events,
          (select coalesce(json_agg(json_build_object('amount', y.amount::text, 'hash', y.transaction_hash, 'at', y.settled_at) order by y.settled_at, y.id), '[]')
           from payments y where y.session_id = c.id) as payments,
          (select coalesce(json_agg(json_build_object('gross', q.gross::text, 'fee', q.fee::text, 'net', q.net::text, 'status', q.status, 'confirmed_at', q.confirmed_at,
             'hash', (select a.transaction_hash from payout_attempts a where a.payout_id = q.id and a.outcome = 'confirmed' limit 1)) order by q.created_at, q.id), '[]')
           from payouts q where q.session_id = c.id) as payouts
        from ${saleSource}
        where c.id = ${id} and c.account_id = ${accountId} and ${matching({ ...only, country: null })}
      `;
      if (!row) return null;
      return {
        sale: toSale(row),
        events: row.events.map((e) => ({ fromStatus: e.from, toStatus: e.to, createdAt: new Date(e.at) })),
        payments: row.payments.map((p) => ({ amount: BigInt(p.amount), transactionHash: p.hash, at: new Date(p.at) })),
        payouts: row.payouts.map((p) => ({
          gross: BigInt(p.gross),
          fee: BigInt(p.fee),
          net: BigInt(p.net),
          status: p.status,
          transactionHash: p.hash,
          confirmedAt: p.confirmed_at === null ? null : new Date(p.confirmed_at),
        })),
      };
    },

    async getBrand(accountId) {
      const rows = await sql<{ id: string; name: string; since: Date; is_brand: boolean }[]>`
        select a.id, a.name, l.created_at as since, l.account_id = ${accountId} as is_brand
        from brand_links l join accounts a on a.id = case when l.account_id = ${accountId} then l.brand_account_id else l.account_id end
        where l.account_id = ${accountId} or l.brand_account_id = ${accountId}
        order by l.created_at, a.id
      `;
      const brand = rows.find((r) => r.is_brand);
      return {
        brand: brand ? { name: brand.name } : null,
        franchises: rows.filter((r) => !r.is_brand).map(({ id, name, since }) => ({ id, name, since })),
      };
    },

    async createBrandInvitation(brandId, tokenHash, ttlSeconds) {
      const [row] = await sql<{ expires_at: Date }[]>`
        insert into brand_invitations (token_hash, brand_account_id, expires_at)
        values (${tokenHash}, ${brandId}, clock_timestamp() + make_interval(secs => ${ttlSeconds})) returning expires_at
      `;
      return row!.expires_at;
    },

    async findBrandInvitation(accountId, tokenHash) {
      const [row] = await sql<{ id: string; name: string }[]>`
        select a.id, a.name from brand_invitations i join accounts a on a.id = i.brand_account_id
        where i.token_hash = ${tokenHash} and i.expires_at > clock_timestamp()
          and (i.used_by is null or exists (
            select 1 from brand_links l where l.account_id = ${accountId} and l.account_id = i.used_by and l.brand_account_id = i.brand_account_id
          ))
      `;
      return row ? { accountId: row.id, name: row.name } : null;
    },

    async joinBrand(accountId, tokenHash) {
      return sql.begin(async (tx) => {
        const [invitation] = await tx<{ brand_account_id: string; used_by: string | null }[]>`
          select brand_account_id, used_by from brand_invitations where token_hash = ${tokenHash} and expires_at > clock_timestamp() for update
        `;
        if (!invitation) return "gone";
        if (invitation.used_by !== null) {
          const same =
            await tx`select 1 from brand_links where account_id = ${accountId} and account_id = ${invitation.used_by} and brand_account_id = ${invitation.brand_account_id}`;
          return same.length > 0 ? "joined" : "gone";
        }
        const linked = await tx`
          insert into brand_links (account_id, brand_account_id) values (${accountId}, ${invitation.brand_account_id})
          on conflict (account_id) do nothing returning account_id
        `;
        // The invitation stays usable: nobody joined with it.
        if (linked.length === 0) return "already";
        await tx`update brand_invitations set used_by = ${accountId} where token_hash = ${tokenHash}`;
        return "joined";
      });
    },

    async leaveBrand(accountId, brandId) {
      const rows = await sql`
        delete from brand_links where account_id = ${accountId}
          and ${brandId === undefined ? sql`true` : sql`brand_account_id = ${brandId}`} returning account_id
      `;
      return rows.length > 0;
    },
  };
}
