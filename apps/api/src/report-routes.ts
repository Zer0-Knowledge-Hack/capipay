import { formatUsdc, SESSION_STATUSES } from "@capipay/domain";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, readJson, storeScope, type AppEnv } from "./app";
import { generateToken, isTokenFormat, sha256Hex } from "./auth";
import { itemsJson } from "./carts";
import type { Group, ReportRepository, Sale, SaleFilter, Totals } from "./report-repository";

export interface ReportRouteDeps {
  merchant: MiddlewareHandler<AppEnv>;
  manager: MiddlewareHandler<AppEnv>;
  staff: MiddlewareHandler<AppEnv>;
  reports: ReportRepository;
}

const MAX_DAYS = 366;
const DAY_MS = 86_400_000;
const PAGE = 50;
/** Enough for a year of a busy store, and still one small file. */
const MAX_EXPORT = 10_000;
const BRAND_INVITATION_TTL_SECONDS = 7 * 24 * 60 * 60;

const day = z.iso.date();
const id = z.string().min(1).max(100);
const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    // An offset such as `+04:00` is valid for JavaScript, and Postgres reads it the other way around.
    return /^[A-Za-z]/.test(tz);
  } catch {
    return false;
  }
};
const filters = {
  from: day,
  to: day,
  tz: z.string().max(64).refine(isTimeZone, "Not a time zone").default("UTC"),
  store_id: id.optional(),
  country: id.optional(),
  member_id: id.optional(),
};
const status = z.enum(SESSION_STATUSES).optional();
// Strict: an option that is not used would give an answer to another question.
export const reportQuery = z.strictObject({ ...filters, scope: z.enum(["account", "brand"]).default("account") });
export const exportQuery = z.strictObject({ ...filters, status });
export const salesQuery = z.strictObject({ ...filters, status, cursor: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(PAGE) });

export const brandTokenBody = z.object({ token: z.string().refine(isTokenFormat, "Not a valid invitation") });

interface Filters {
  from: string;
  to: string;
  tz: string;
  store_id?: string | undefined;
  country?: string | undefined;
  member_id?: string | undefined;
}

function readQuery<T extends Filters>(c: Context, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new ApiError(400, "invalid_request", `${issue.path.join(".") || "query"}: ${issue.message}`);
  }
  const days = (Date.parse(parsed.data.to) - Date.parse(parsed.data.from)) / DAY_MS + 1;
  if (days < 1 || days > MAX_DAYS) throw new ApiError(400, "invalid_request", `A period has from 1 to ${MAX_DAYS} days`);
  return parsed.data;
}

/** The stores of the person, and the one that they asked for if it is one of theirs. */
function filterOf(c: Context<AppEnv>, q: Filters): SaleFilter {
  const scope = storeScope(c);
  const storeIds = q.store_id === undefined ? scope : scope === null || scope.includes(q.store_id) ? [q.store_id] : [];
  return { from: q.from, to: q.to, tz: q.tz, storeIds, country: q.country ?? null, memberId: ownSales(c) ?? q.member_id ?? null };
}

/** A cashier only sees the sales that they made. */
function ownSales(c: Context<AppEnv>): string | null {
  const member = c.get("member");
  return member?.role === "cashier" ? member.id : null;
}

/** The average in whole cents: more digits say nothing to a person. */
const CENT = 100_000n;
function average({ collected, sales }: Totals): bigint {
  if (sales === 0) return 0n;
  const unit = CENT * BigInt(sales);
  return ((collected + unit / 2n) / unit) * CENT;
}

const totalsJson = (totals: Totals) => ({
  collected: formatUsdc(totals.collected),
  fees: formatUsdc(totals.fees),
  net: formatUsdc(totals.collected - totals.fees),
  sales: totals.sales,
  average: formatUsdc(average(totals)),
});
const groupsJson = (groups: Group[]) => groups.map((g) => ({ ...g, collected: formatUsdc(g.collected) }));

const saleJson = (s: Sale) => ({
  id: s.id,
  created_at: s.createdAt.toISOString(),
  status: s.status,
  store_id: s.storeId,
  store_name: s.storeName,
  member_name: s.memberName,
  items: itemsJson(s.items),
  amount: formatUsdc(s.amount),
  paid_total: formatUsdc(s.paidTotal),
  fee: s.fee === null ? null : formatUsdc(s.fee),
  net: s.net === null ? null : formatUsdc(s.net),
  payout_status: s.payoutStatus,
});

/** One value of a CSV. A text that a spreadsheet would run as a formula gets a quote before it. */
function csv(value: string | null): string {
  const text = value === null ? "" : /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const COLUMNS = [
  "id",
  "created_at",
  "status",
  "store",
  "seller",
  "items",
  "amount_usdc",
  "paid_usdc",
  "fee_usdc",
  "net_usdc",
  "payout_status",
  "payout_transaction",
];
const saleCsv = (sale: Sale): string => {
  const s = saleJson(sale);
  const items = s.items?.map((i) => `${i.quantity} x ${[i.name, i.variant_name].filter(Boolean).join(" ")}`).join("; ") ?? null;
  return [s.id, s.created_at, s.status, s.store_name, s.member_name, items, s.amount, s.paid_total, s.fee, s.net, s.payout_status, sale.payoutHash]
    .map(csv)
    .join(",");
};

const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);

export function mountReportRoutes(app: Hono<AppEnv>, { merchant, manager, staff, reports }: ReportRouteDeps): void {
  app.get("/v1/reports", manager, async (c) => {
    const q = readQuery(c, reportQuery);
    const accountId = c.get("accountId");
    const brand = q.scope === "brand";
    if (brand && storeScope(c) !== null) throw new ApiError(403, "forbidden", "Your role does not allow this");
    const accountIds = brand ? [accountId, ...(await reports.getBrand(accountId)).franchises.map((f) => f.id)] : [accountId];
    const r = await reports.report(accountIds, filterOf(c, q));
    return c.json({
      period: { from: q.from, to: q.to },
      previous_period: r.previousPeriod,
      totals: totalsJson(r.totals),
      previous_totals: totalsJson(r.previousTotals),
      by_day: r.byDay.map((d) => ({ ...d, collected: formatUsdc(d.collected) })),
      by_business: groupsJson(r.byBusiness),
      by_store: groupsJson(r.byStore),
      by_country: groupsJson(r.byCountry),
      // Who works at a franchise and what it sells is not the brand's business: it accepted to show totals.
      by_member: brand ? [] : groupsJson(r.byMember),
      top_products: brand ? [] : r.topProducts.map((p) => ({ ...p, collected: formatUsdc(p.collected) })),
    });
  });

  app.get("/v1/sales", staff, async (c) => {
    const q = readQuery(c, salesQuery);
    const filter = { ...filterOf(c, q), status: q.status ?? null, cursor: q.cursor ?? null };
    const sales = await reports.listSales(c.get("accountId"), { ...filter, limit: q.limit + 1 });
    const page = sales.slice(0, q.limit);
    return c.json({ data: page.map(saleJson), next_cursor: sales.length > q.limit ? page.at(-1)!.id : null });
  });

  app.get("/v1/sales/export", manager, async (c) => {
    const q = readQuery(c, exportQuery);
    const sales = await reports.listSales(c.get("accountId"), { ...filterOf(c, q), status: q.status ?? null, cursor: null, limit: MAX_EXPORT + 1 });
    if (sales.length > MAX_EXPORT) throw new ApiError(422, "export_too_large", `A file has up to ${MAX_EXPORT} sales. Choose a shorter period`);
    // The mark at the start makes spreadsheets read the accents right.
    return c.body(`\uFEFF${[COLUMNS.join(","), ...sales.map(saleCsv)].join("\r\n")}\r\n`, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="capipay-sales-${q.from}-${q.to}.csv"`,
      "cache-control": "no-store",
    });
  });

  app.get("/v1/sales/:id", staff, async (c) => {
    const detail = await reports.getSale(c.get("accountId"), c.req.param("id"), { storeIds: storeScope(c), memberId: ownSales(c) });
    if (!detail) throw notFound("Sale");
    return c.json({
      sale: saleJson(detail.sale),
      events: detail.events.map((e) => ({ from_status: e.fromStatus, to_status: e.toStatus, at: e.createdAt.toISOString() })),
      payments: detail.payments.map((p) => ({ amount: formatUsdc(p.amount), transaction_hash: p.transactionHash, at: p.at.toISOString() })),
      payouts: detail.payouts.map((p) => ({
        gross: formatUsdc(p.gross),
        fee: formatUsdc(p.fee),
        net: formatUsdc(p.net),
        status: p.status,
        transaction_hash: p.transactionHash,
        confirmed_at: p.confirmedAt?.toISOString() ?? null,
      })),
    });
  });

  app.get("/v1/brand", merchant, async (c) => {
    const { brand, franchises } = await reports.getBrand(c.get("accountId"));
    return c.json({ brand, franchises: franchises.map((f) => ({ id: f.id, name: f.name, since: f.since.toISOString() })) });
  });

  app.post("/v1/brand/invitations", merchant, async (c) => {
    const token = generateToken();
    const expires = await reports.createBrandInvitation(c.get("accountId"), await sha256Hex(token), BRAND_INVITATION_TTL_SECONDS);
    return c.json({ token, expires_at: expires.toISOString() }, 201);
  });

  const invitationGone = () => new ApiError(404, "not_found", "This invitation does not work anymore, ask for another one");
  const readInvitation = async (c: Context<AppEnv>) => {
    const { token } = await readJson(c, brandTokenBody);
    const hash = await sha256Hex(token);
    const brand = await reports.findBrandInvitation(c.get("accountId"), hash);
    if (!brand) throw invitationGone();
    return { hash, brand };
  };

  app.post("/v1/brand/invitation", merchant, async (c) => c.json({ brand: { name: (await readInvitation(c)).brand.name } }));

  app.post("/v1/brand/join", merchant, async (c) => {
    const { hash, brand } = await readInvitation(c);
    if (brand.accountId === c.get("accountId")) throw new ApiError(422, "invalid_brand", "A business cannot be its own franchise");
    const result = await reports.joinBrand(c.get("accountId"), hash);
    if (result === "gone") throw invitationGone();
    if (result === "already") throw new ApiError(409, "already_in_brand", "This business already belongs to a brand. Leave it first");
    return c.json({ brand: { name: brand.name } });
  });

  app.post("/v1/brand/leave", merchant, async (c) => {
    if (!(await reports.leaveBrand(c.get("accountId")))) throw notFound("Brand");
    return c.json({ left: true });
  });

  app.delete("/v1/brand/franchises/:id", merchant, async (c) => {
    if (!(await reports.leaveBrand(c.req.param("id"), c.get("accountId")))) throw notFound("Franchise");
    return c.json({ removed: true });
  });
}
