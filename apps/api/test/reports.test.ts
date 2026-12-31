import { describe, expect, test } from "bun:test";
import { ADDRESS, useApi } from "./api";
import { browser } from "./browser";
import { hasDatabase } from "./db";
import { fakeGoogle } from "./google-keys";

const google = await fakeGoogle();
const api = useApi({ googleKeys: async () => [google.publicKey] });
const code = (res: { status: number; body: any }) => [res.status, res.body.error?.code];
const RANGE = "from=2026-12-10&to=2026-12-12&tz=America/La_Paz";

/** A paid and settled sale at that moment. 1% is the fee, as the settlement does. */
async function paid(session: { id: string; amount: string }, at: string) {
  const sql = api.db.sql();
  const gross = Math.round(Number(session.amount) * 1e7);
  await sql`update checkout_sessions set status = 'paid', paid_total = amount, created_at = ${at} where id = ${session.id}`;
  await sql`
    insert into payouts (id, session_id, account_id, network, asset, gross, fee, net, created_at)
    select ${"po_" + session.id}, id, account_id, 'stellar:testnet', 'USDC:G', ${gross}, ${gross / 100}, ${gross - gross / 100}, ${at}
    from checkout_sessions where id = ${session.id}
  `;
}

async function business(sub: string, country = "BO") {
  const owner = browser(api, google);
  const { storeId, member } = await owner.owner(sub);
  await owner.call("PUT", "/v1/account/payout_address", { address: ADDRESS });
  await owner.call("PATCH", `/v1/stores/${storeId}`, { country });
  const main = (await owner.call("GET", "/v1/stores")).body.data[0].id as string;
  const join = async (role: string) => {
    const { body } = await owner.call("POST", "/v1/members/invitations", { name: role, role, store_ids: [storeId] });
    const page = browser(api, google);
    const res = await page.call("POST", "/v1/auth/invitation/accept", { token: body.token, pin: "402918" });
    return { ...page, id: res.body.member.id as string };
  };
  const sell = async (who: { call: typeof owner.call }, amount: string, at: string | null, store = storeId) => {
    const sale = (await who.call("POST", "/v1/checkout_sessions", { amount, store_id: store })).body as { id: string; amount: string };
    if (at) await paid(sale, at);
    return sale;
  };
  return { owner, ownerId: member.id as string, storeId, main, manager: await join("manager"), cashier: await join("cashier"), sell };
}

describe.skipIf(!hasDatabase)("reports", () => {
  test("add up what was collected, by day, store, country and person, next to the period before", async () => {
    const b = await business("rp-1");
    await b.sell(b.cashier, "10.00", "2026-12-10T12:00:00Z");
    // 23:30 of December 11 in La Paz, already the 12th in UTC.
    await b.sell(b.owner, "20.00", "2026-12-12T03:30:00Z", b.main);
    await b.sell(b.cashier, "5.00", "2026-12-08T12:00:00Z");
    await b.sell(b.cashier, "99.00", "2026-12-13T12:00:00Z");
    const { status, body } = await b.owner.call("GET", `/v1/reports?${RANGE}`);
    expect(status).toBe(200);
    expect(body.period).toEqual({ from: "2026-12-10", to: "2026-12-12" });
    expect(body.previous_period).toEqual({ from: "2026-12-07", to: "2026-12-09" });
    expect(body.totals).toEqual({ collected: "30.00", fees: "0.30", net: "29.70", sales: 2, average: "15.00" });
    expect(body.previous_totals).toEqual({ collected: "5.00", fees: "0.05", net: "4.95", sales: 1, average: "5.00" });
    expect(body.by_day).toEqual([
      { date: "2026-12-10", collected: "10.00", sales: 1 },
      { date: "2026-12-11", collected: "20.00", sales: 1 },
      { date: "2026-12-12", collected: "0.00", sales: 0 },
    ]);
    expect(body.by_store).toEqual([
      { id: b.main, name: "Cafe Lima", collected: "20.00", sales: 1 },
      { id: b.storeId, name: "Centro", collected: "10.00", sales: 1 },
    ]);
    expect(body.by_country).toEqual([
      { id: null, name: null, collected: "20.00", sales: 1 },
      { id: "BO", name: null, collected: "10.00", sales: 1 },
    ]);
    expect(body.by_member).toEqual([
      { id: b.ownerId, name: "Ana Lima", collected: "20.00", sales: 1 },
      { id: b.cashier.id, name: "cashier", collected: "10.00", sales: 1 },
    ]);
    for (const [filter, total] of [
      [`store_id=${b.main}`, "20.00"],
      ["country=BO", "10.00"],
      [`member_id=${b.cashier.id}`, "10.00"],
      ["country=PE", "0.00"],
    ]) {
      expect((await b.owner.call("GET", `/v1/reports?${RANGE}&${filter}`)).body.totals.collected).toBe(total);
    }
  });

  test("round the average to cents", async () => {
    const b = await business("rp-6");
    for (const amount of ["10.00", "5.00", "5.00"]) await b.sell(b.owner, amount, "2026-12-10T12:00:00Z");
    expect((await b.owner.call("GET", `/v1/reports?${RANGE}`)).body.totals.average).toBe("6.67");
  });

  test("rank the products that sold", async () => {
    const b = await business("rp-2");
    const product = (
      await b.owner.call("POST", "/v1/products", {
        name: "Latte",
        variants: [
          { name: "S", price: "2.00" },
          { name: "L", price: "3.00" },
        ],
      })
    ).body;
    const items = product.variants.map((v: any, i: number) => ({ variant_id: v.id, quantity: i + 1 }));
    const sale = (await b.cashier.call("POST", "/v1/checkout_sessions", { items })).body as { id: string; amount: string };
    await paid(sale, "2026-12-10T12:00:00Z");
    expect((await b.owner.call("GET", `/v1/reports?${RANGE}`)).body.top_products).toEqual([
      { id: product.id, name: "Latte", quantity: 3, collected: "8.00" },
    ]);
  });

  test("a manager sees only their stores, and a cashier none", async () => {
    const b = await business("rp-3");
    await b.sell(b.owner, "20.00", "2026-12-11T12:00:00Z", b.main);
    await b.sell(b.owner, "7.00", "2026-12-11T12:00:00Z");
    expect((await b.manager.call("GET", `/v1/reports?${RANGE}`)).body.totals.collected).toBe("7.00");
    expect((await b.manager.call("GET", `/v1/reports?${RANGE}&store_id=${b.main}`)).body.totals.collected).toBe("0.00");
    expect((await b.cashier.call("GET", `/v1/reports?${RANGE}`)).status).toBe(403);
    const other = await business("rp-4");
    expect((await other.owner.call("GET", `/v1/reports?${RANGE}&store_id=${b.storeId}`)).body.totals.sales).toBe(0);
  });

  test("refuse an option that they would ignore", async () => {
    const b = await business("rp-7");
    for (const path of ["reports?status=paid&", "sales?scope=brand&", "sales/export?limit=5&", "reports?stor_id=x&"]) {
      expect(code(await b.owner.call("GET", `/v1/${path}${RANGE}`))).toEqual([400, "invalid_request"]);
    }
  });

  test("refuse a period that makes no sense", async () => {
    const b = await business("rp-5");
    for (const q of [
      "",
      "from=2026-12-12&to=2026-12-10",
      "from=2026-02-30&to=2026-03-01",
      "from=2024-01-01&to=2026-01-01",
      "from=2026-12-10&to=2026-12-12&tz=Nowhere/City",
      "from=x&to=y",
    ]) {
      expect(code(await b.owner.call("GET", `/v1/reports?${q}`))).toEqual([400, "invalid_request"]);
    }
  });
});

describe.skipIf(!hasDatabase)("the list of sales", () => {
  test("has filters and pages, and each person sees theirs", async () => {
    const b = await business("sl-1");
    const one = await b.sell(b.cashier, "10.00", "2026-12-10T12:00:00Z");
    const two = await b.sell(b.owner, "20.00", "2026-12-11T12:00:00Z", b.main);
    const three = await b.sell(b.owner, "30.00", "2026-12-12T12:00:00Z");
    const ids = async (who: { call: typeof b.owner.call }, q = "") =>
      (await who.call("GET", `/v1/sales?${RANGE}${q}`)).body.data.map((s: any) => s.id);
    expect(await ids(b.owner)).toEqual([three.id, two.id, one.id]);
    expect(await ids(b.manager)).toEqual([three.id, one.id]);
    expect(await ids(b.cashier)).toEqual([one.id]);
    expect(await ids(b.owner, `&store_id=${b.main}`)).toEqual([two.id]);
    expect(await ids(b.owner, "&status=expired")).toEqual([]);
    expect((await b.owner.call("GET", `/v1/sales?${RANGE}&status=nope`)).status).toBe(400);
    const first = (await b.owner.call("GET", `/v1/sales?${RANGE}&limit=2`)).body;
    expect(first.data.map((s: any) => s.id)).toEqual([three.id, two.id]);
    const rest = (await b.owner.call("GET", `/v1/sales?${RANGE}&limit=2&cursor=${first.next_cursor}`)).body;
    expect([rest.data.map((s: any) => s.id), rest.next_cursor]).toEqual([[one.id], null]);
    expect(rest.data[0]).toMatchObject({
      amount: "10.00",
      status: "paid",
      store_name: "Centro",
      member_name: "cashier",
      fee: "0.10",
      net: "9.90",
      payout_status: "pending",
    });
    const other = await business("sl-2");
    expect(await ids(other.owner)).toEqual([]);
  });

  test("a sale tells its story: status, payments and payout, with their transactions", async () => {
    const b = await business("sl-3");
    const sale = await b.sell(b.cashier, "10.00", "2026-12-10T12:00:00Z");
    const sql = api.db.sql();
    await sql`insert into payments (id, network, asset, operation_id, transaction_hash, session_id, amount, settled_at) values (${"pay_" + sale.id}, 'stellar:testnet', 'USDC:G', ${sale.id}, 'hash_in', ${sale.id}, 100000000, '2026-12-10T12:00:05Z')`;
    await sql`insert into payout_attempts (transaction_hash, payout_id, network, address, envelope, valid_until, outcome) values (${"out_" + sale.id}, ${"po_" + sale.id}, 'stellar:testnet', 'G', 'x', now(), 'confirmed')`;
    const { body } = await b.cashier.call("GET", `/v1/sales/${sale.id}`);
    expect(body.sale.id).toBe(sale.id);
    expect(body.payments).toEqual([{ amount: "10.00", transaction_hash: "hash_in", at: "2026-12-10T12:00:05.000Z" }]);
    expect(body.payouts).toEqual([
      { gross: "10.00", fee: "0.10", net: "9.90", status: "pending", transaction_hash: "out_" + sale.id, confirmed_at: null },
    ]);
    expect(body.events[0]).toMatchObject({ from_status: null, to_status: "created" });
    const mine = await b.sell(b.owner, "1.00", null);
    expect((await b.cashier.call("GET", `/v1/sales/${mine.id}`)).status).toBe(404);
    const other = await business("sl-4");
    expect((await other.owner.call("GET", `/v1/sales/${sale.id}`)).status).toBe(404);
  });

  test("goes to a CSV file that a spreadsheet cannot run", async () => {
    const b = await business("sl-5");
    await b.owner.call("PATCH", `/v1/stores/${b.storeId}`, { name: '=HYPERLINK("x"),1' });
    const sale = await b.sell(b.cashier, "10.00", "2026-12-10T12:00:00Z");
    const cookie = [...b.owner.cookies].map(([n, v]) => `${n}=${v}`).join("; ");
    const res = await api.raw("GET", `/v1/sales/export?${RANGE}`, { cookie, "sec-fetch-site": "same-origin" });
    expect([res.headers.get("content-type"), res.headers.get("content-disposition")]).toEqual([
      "text/csv; charset=utf-8",
      'attachment; filename="capipay-sales-2026-12-10-2026-12-12.csv"',
    ]);
    const lines = (await res.text()).replace("\uFEFF", "").trimEnd().split("\r\n");
    expect(lines[0]).toBe("id,created_at,status,store,seller,items,amount_usdc,paid_usdc,fee_usdc,net_usdc,payout_status,payout_transaction");
    expect(lines[1]).toBe(`${sale.id},2026-12-10T12:00:00.000Z,paid,"'=HYPERLINK(""x""),1",cashier,,10.00,10.00,0.10,9.90,pending,`);
    expect(lines).toHaveLength(2);
  });
});

describe.skipIf(!hasDatabase)("a brand and its franchises", () => {
  test("a brand sees the totals of the ones that accept, and nothing else of them", async () => {
    const brand = await business("br-1");
    const shop = await business("br-2", "PE");
    const { variants } = (await shop.owner.call("POST", "/v1/products", { name: "Secret", variants: [{ name: "", price: "1.00" }] })).body;
    await shop.owner.call("PATCH", `/v1/stores/${shop.storeId}`, { shop_enabled: true });
    await brand.sell(brand.owner, "10.00", "2026-12-10T12:00:00Z");
    const cart = await shop.owner.call("POST", "/v1/checkout_sessions", {
      items: [{ variant_id: variants[0].id, quantity: 40 }],
      store_id: shop.storeId,
    });
    await paid(cart.body as { id: string; amount: string }, "2026-12-10T12:00:00Z");
    const { token } = (await brand.owner.call("POST", "/v1/brand/invitations")).body;
    expect((await shop.owner.call("POST", "/v1/brand/invitation", { token })).body).toEqual({ brand: { name: "Cafe Lima" } });
    expect((await shop.manager.call("POST", "/v1/brand/join", { token })).status).toBe(403);
    expect(code(await brand.owner.call("POST", "/v1/brand/join", { token }))).toEqual([422, "invalid_brand"]);
    expect((await shop.owner.call("POST", "/v1/brand/join", { token })).status).toBe(200);
    // Its first answer may have been lost.
    expect((await shop.owner.call("POST", "/v1/brand/join", { token })).status).toBe(200);
    expect((await (await business("br-6")).owner.call("POST", "/v1/brand/join", { token })).status).toBe(404);
    const report = (await brand.owner.call("GET", `/v1/reports?${RANGE}&scope=brand`)).body;
    expect(report.totals.collected).toBe("50.00");
    expect(report.by_business.map((x: any) => x.collected)).toEqual(["40.00", "10.00"]);
    expect([report.by_member, report.top_products]).toEqual([[], []]);
    expect(report.by_country.map((x: any) => x.id)).toEqual(["PE", "BO"]);
    expect((await brand.owner.call("GET", `/v1/reports?${RANGE}`)).body.totals.collected).toBe("10.00");
    expect((await brand.owner.call("GET", `/v1/sales?${RANGE}&store_id=${shop.storeId}`)).body.data).toEqual([]);
    expect(code(await brand.manager.call("GET", `/v1/reports?${RANGE}&scope=brand`))).toEqual([403, "forbidden"]);
    const mine = (await shop.owner.call("GET", "/v1/brand")).body;
    expect([mine.brand.name, mine.franchises]).toEqual(["Cafe Lima", []]);
    const [franchise] = (await brand.owner.call("GET", "/v1/brand")).body.franchises;
    expect(franchise.name).toBe("Cafe Lima");
    expect((await shop.owner.call("POST", "/v1/brand/leave")).status).toBe(200);
    expect((await shop.owner.call("POST", "/v1/brand/join", { token })).status).toBe(404);
    expect((await brand.owner.call("GET", `/v1/reports?${RANGE}&scope=brand`)).body.totals.collected).toBe("10.00");
  });

  test("a business has one brand at most, and the brand can end it too", async () => {
    const [a, b, shop] = [await business("br-3"), await business("br-4"), await business("br-5")];
    const invite = async (x: typeof a) => (await x.owner.call("POST", "/v1/brand/invitations")).body.token;
    await shop.owner.call("POST", "/v1/brand/join", { token: await invite(a) });
    expect(code(await shop.owner.call("POST", "/v1/brand/join", { token: await invite(b) }))).toEqual([409, "already_in_brand"]);
    const id = (await a.owner.call("GET", "/v1/brand")).body.franchises[0].id;
    expect((await b.owner.call("DELETE", `/v1/brand/franchises/${id}`)).status).toBe(404);
    expect((await a.owner.call("DELETE", `/v1/brand/franchises/${id}`)).status).toBe(200);
    expect((await shop.owner.call("GET", "/v1/brand")).body.brand).toBeNull();
  });
});
