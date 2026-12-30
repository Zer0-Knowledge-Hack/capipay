import { describe, expect, test } from "bun:test";
import { loadMigrations, migrate } from "../scripts/migrations";
import { ADDRESS, useApi } from "./api";
import { browser } from "./browser";
import { hasDatabase, useTestDatabase } from "./db";
import { fakeGoogle } from "./google-keys";

const google = await fakeGoogle();
const api = useApi({ googleKeys: async () => [google.publicKey] });
const PIN = "402918";
const code = (res: { status: number; body: any }) => [res.status, res.body.error?.code];

/** An owner who can be paid, with a second store, and one person of each role in it. */
async function business(sub: string) {
  const owner = browser(api, google);
  const { storeId, member } = await owner.owner(sub);
  await owner.call("PUT", "/v1/account/payout_address", { address: ADDRESS });
  const join = async (role: string, store_ids = [storeId]) => {
    const { body } = await owner.call("POST", "/v1/members/invitations", { name: role, role, store_ids });
    const page = browser(api, google);
    const res = await page.call("POST", "/v1/auth/invitation/accept", { token: body.token, pin: PIN });
    return { ...page, id: res.body.member.id as string };
  };
  const main = (await owner.call("GET", "/v1/stores")).body.data[0].id as string;
  return { owner, ownerId: member.id as string, storeId, main, manager: await join("manager"), cashier: await join("cashier"), join };
}

describe.skipIf(!hasDatabase)("stores", () => {
  test("a new account has a default store, and a sale that names none belongs to it", async () => {
    const { api_key, account } = await api.newMerchant();
    const stores = (await api.call("GET", "/v1/stores", api_key)).body.data;
    expect(stores).toMatchObject([{ name: account.name, account_id: account.id, country: null, is_default: true }]);
    const link = await api.call("POST", "/v1/payment_links", api_key, { name: "Latte", amount: "1.00" });
    const session = await api.call("POST", "/v1/checkout_sessions", api_key, { amount: "1.00" });
    expect([link.body.store_id, session.body.store_id]).toEqual([stores[0].id, stores[0].id]);
  });

  test("have a country, and only the owner changes them", async () => {
    const { owner, storeId, manager } = await business("st-1");
    const made = await owner.call("POST", "/v1/stores", { name: "Cusco", country: "PE" });
    expect([made.status, made.body.country, made.body.is_default]).toEqual([201, "PE", false]);
    expect(code(await owner.call("POST", "/v1/stores", { name: "X", country: "XX" }))).toEqual([422, "invalid_country"]);
    const changed = await owner.call("PATCH", `/v1/stores/${storeId}`, { country: "BO" });
    expect([changed.status, changed.body.name, changed.body.country]).toEqual([200, "Centro", "BO"]);
    expect((await owner.call("PATCH", `/v1/stores/${storeId}`, { name: "Sur", country: null })).body).toMatchObject({ name: "Sur", country: null });
    expect((await manager.call("PATCH", `/v1/stores/${storeId}`, { name: "Mine" })).status).toBe(403);
    const other = await business("st-2");
    expect((await other.owner.call("PATCH", `/v1/stores/${storeId}`, { name: "Mine" })).status).toBe(404);
  });
});

describe.skipIf(!hasDatabase)("the description of a store", () => {
  test("is what its buyers read in the shop, and other changes keep it", async () => {
    const { owner, storeId } = await business("ds-1");
    expect((await owner.call("GET", "/v1/stores")).body.data[0].description).toBe("");
    const changed = await owner.call("PATCH", `/v1/stores/${storeId}`, { description: "  Coffee from Los Yungas.  ", shop_enabled: true });
    expect([changed.status, changed.body.description]).toEqual([200, "Coffee from Los Yungas."]);
    await owner.call("PATCH", `/v1/stores/${storeId}`, { name: "Sur" });
    const shop = await api.call("GET", `/v1/public/shops/${storeId}`);
    expect(shop.body.store).toMatchObject({ name: "Sur", description: "Coffee from Los Yungas." });
    expect((await owner.call("PATCH", `/v1/stores/${storeId}`, { description: "" })).body.description).toBe("");
  });

  test("is only for the owner to change", async () => {
    const { manager, cashier, storeId } = await business("ds-3");
    for (const member of [manager, cashier]) {
      expect((await member.call("PATCH", `/v1/stores/${storeId}`, { description: "Mine" })).status).toBe(403);
    }
  });

  test("has a limit", async () => {
    const { owner, storeId } = await business("ds-2");
    expect((await owner.call("PATCH", `/v1/stores/${storeId}`, { description: "x".repeat(200) })).status).toBe(200);
    expect(code(await owner.call("PATCH", `/v1/stores/${storeId}`, { description: "x".repeat(201) }))).toEqual([400, "invalid_request"]);
  });
});

describe.skipIf(!hasDatabase)("people at their stores", () => {
  test("a manager handles the links of their stores and no others", async () => {
    const { owner, manager, storeId, main } = await business("mg-1");
    const theirs = await manager.call("POST", "/v1/payment_links", { name: "Latte", amount: "1.00" });
    expect([theirs.status, theirs.body.store_id]).toEqual([201, storeId]);
    const hidden = (await owner.call("POST", "/v1/payment_links", { name: "Main", amount: "1.00" })).body;
    expect(hidden.store_id).toBe(main);
    expect((await manager.call("GET", "/v1/payment_links")).body.data.map((l: any) => l.id)).toEqual([theirs.body.id]);
    expect((await owner.call("GET", "/v1/payment_links")).body.data).toHaveLength(2);
    expect((await manager.call("GET", `/v1/payment_links/${hidden.id}`)).status).toBe(404);
    expect((await manager.call("POST", `/v1/payment_links/${hidden.id}/deactivate`)).status).toBe(404);
    expect((await owner.call("GET", `/v1/payment_links/${hidden.id}`)).body.active).toBe(true);
    expect(code(await manager.call("POST", "/v1/payment_links", { name: "x", amount: "1.00", store_id: main }))).toEqual([422, "invalid_store"]);
    expect((await manager.call("POST", `/v1/payment_links/${theirs.body.id}/deactivate`)).body.active).toBe(false);
  });

  test("a cashier charges at their store, and the sale keeps who made it", async () => {
    const { owner, cashier, storeId, main } = await business("cs-1");
    const sale = await cashier.call("POST", "/v1/checkout_sessions", { amount: "2.00" });
    expect([sale.status, sale.body.store_id, sale.body.created_by]).toEqual([201, storeId, cashier.id]);
    expect((await cashier.call("GET", `/v1/checkout_sessions/${sale.body.id}`)).status).toBe(200);
    expect((await cashier.call("GET", `/v1/checkout_sessions/${sale.body.id}/events`)).status).toBe(200);
    const other = (await owner.call("POST", "/v1/checkout_sessions", { amount: "1.00", store_id: main })).body;
    expect((await cashier.call("GET", `/v1/checkout_sessions/${other.id}`)).status).toBe(404);
    expect((await cashier.call("GET", `/v1/checkout_sessions/${other.id}/events`)).status).toBe(404);
    expect(code(await cashier.call("POST", "/v1/checkout_sessions", { amount: "1.00", store_id: main }))).toEqual([422, "invalid_store"]);
    expect((await cashier.call("GET", "/v1/stores")).body.data.map((s: any) => s.id)).toEqual([storeId]);
  });

  test("a cashier does not touch links, and no manager reaches the account", async () => {
    const { manager, cashier } = await business("no-1");
    const refused = [
      await cashier.call("GET", "/v1/payment_links"),
      await cashier.call("POST", "/v1/payment_links", { name: "x", amount: "1.00" }),
      await manager.call("POST", "/v1/stores", { name: "x" }),
      await manager.call("GET", "/v1/account"),
      await manager.call("PUT", "/v1/account/payout_address", { address: ADDRESS }),
      await manager.call("GET", "/v1/webhook_endpoints"),
    ];
    expect(refused.map(code)).toEqual(refused.map(() => [403, "forbidden"]));
  });

  test("somebody with several stores has to say which one", async () => {
    const { join, storeId, main } = await business("two-1");
    const both = await join("cashier", [storeId, main]);
    expect(code(await both.call("POST", "/v1/checkout_sessions", { amount: "1.00" }))).toEqual([422, "store_required"]);
    expect((await both.call("POST", "/v1/checkout_sessions", { amount: "1.00", store_id: main })).status).toBe(201);
  });
});

test.skipIf(!hasDatabase)("an account knows what it collected this month, and nothing of last month or of others", async () => {
  const { api_key, account } = await api.newMerchant();
  const other = await api.newMerchant();
  const month = "date_trunc('month', now() at time zone 'utc') at time zone 'utc'";
  const collect = async (key: string, accountId: string, gross: string, at: string) => {
    const sale = (await api.call("POST", "/v1/checkout_sessions", key, { amount: "1.00" })).body;
    await api.db.sql().unsafe(`
      insert into payouts (id, session_id, account_id, network, asset, gross, fee, net, created_at)
      values ('po_${crypto.randomUUID()}', '${sale.id}', '${accountId}', 'stellar:testnet', 'USDC:G', ${gross}, 0, ${gross}, ${at})`);
  };
  const collected = async (key: string) => (await api.call("GET", "/v1/account", key)).body.collected_this_month;
  expect([account.collected_this_month, await collected(api_key)]).toEqual(["0.00", "0.00"]);
  await collect(api_key, account.id, "2995000000", month);
  await collect(api_key, account.id, "5000001", "now()");
  await collect(api_key, account.id, "10000000", `${month} - interval '1 second'`);
  await collect(other.api_key, other.account.id, "70000000", "now()");
  expect(await collected(api_key)).toBe("300.0000001");
});

describe.skipIf(!hasDatabase)("0017 keeps existing sales", () => {
  const db = useTestDatabase("0017");

  test("gives a default store to every account, link and session, and moves none that had one", async () => {
    const sql = db.sql();
    await sql`insert into accounts (id, name) values ('acct_1', 'Cafe Lima'), ('acct_2', 'Empty')`;
    await sql`insert into stores (id, account_id, name) values ('store_1', 'acct_1', 'Centro')`;
    await sql`
      insert into payment_links (id, account_id, store_id, name, amount, session_ttl_seconds)
      values ('plink_1', 'acct_1', 'store_1', 'a', 1000000, 600), ('plink_2', 'acct_1', null, 'b', 1000000, 600)
    `;
    await sql`
      insert into checkout_sessions (id, account_id, store_id, amount, status, expires_at, created_at)
      values ('cs_1', 'acct_1', 'store_1', 1000000, 'paid', now() + interval '1 hour', now()),
             ('cs_2', 'acct_1', null, 1000000, 'paid', now() + interval '1 hour', now())
    `;
    await migrate(sql, await loadMigrations());
    const defaults = await sql`select account_id, id, name from stores where is_default order by account_id`;
    expect(defaults.map((s) => [s.account_id, s.name])).toEqual([
      ["acct_1", "Cafe Lima"],
      ["acct_2", "Empty"],
    ]);
    const main = defaults[0]!.id;
    expect((await sql`select id, store_id from payment_links order by id`).map((r) => r.store_id)).toEqual(["store_1", main]);
    expect((await sql`select id, store_id from checkout_sessions order by id`).map((r) => r.store_id)).toEqual(["store_1", main]);
  });
});
