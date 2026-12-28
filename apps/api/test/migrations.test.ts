import { describe, expect, test } from "bun:test";
import { loadMigrations, migrate } from "../scripts/migrations";
import { hasDatabase, useTestDatabase } from "./db";

test("migrations are loaded in name order", async () => {
  const names = (await loadMigrations()).map((m) => m.name);
  expect(names.length).toBeGreaterThan(0);
  expect(names).toEqual([...names].sort());
  expect(names[0]).toBe("0001_accounts_stores.sql");
});

describe.skipIf(!hasDatabase)("0005 keeps existing sessions and payments", () => {
  const db = useTestDatabase("0005");

  test("moves memos, operations and assets to the network-neutral columns", async () => {
    const sql = db.sql();
    const memo = "9223372036854775807";
    await sql`insert into accounts (id, name) values ('acct_1', 'Cafe Lima')`;
    await sql`
      insert into checkout_sessions (id, account_id, amount, memo, status, paid_total, expires_at, created_at)
      values ('cs_1', 'acct_1', 100000000, ${memo}, 'paid', 100000000, now() + interval '10 minutes', now())
    `;
    const row = { transaction_hash: "tx", amount: "100000000", ledger_closed_at: new Date("2026-12-20T03:10:00Z") };
    const none = { session_id: null, asset_code: null, asset_issuer: null, memo_type: null, memo: null };
    const old = [
      { ...row, ...none, id: "pay_1", horizon_operation_id: "1", session_id: "cs_1", asset_code: "USDC", asset_issuer: "GA", memo_type: "id", memo, unallocated_reason: null },
      { ...row, ...none, id: "pay_2", horizon_operation_id: "2", unallocated_reason: "wrong_asset" },
      { ...row, ...none, id: "pay_3", horizon_operation_id: "3", asset_code: "USDC", asset_issuer: "GA", memo_type: "text", memo: "hi", unallocated_reason: "unknown_memo" },
    ];
    for (const payment of old) await sql`insert into payments ${sql(payment)}`;

    await migrate(sql, (await loadMigrations()).filter((m) => m.name < "0006"));

    expect([...(await sql`select * from session_references`)]).toEqual([
      { session_id: "cs_1", network: "stellar:testnet", type: "memo_id", value: memo },
    ]);
    const rows = await sql`
      select id, network, operation_id, session_id, asset, amount::text, reference_type, reference_value, settled_at, unallocated_reason
      from payments order by id
    `;
    const now = { network: "stellar:testnet", amount: "100000000", settled_at: row.ledger_closed_at };
    expect([...rows]).toEqual([
      { ...now, id: "pay_1", operation_id: "1", session_id: "cs_1", asset: "USDC:GA", reference_type: "memo_id", reference_value: memo, unallocated_reason: null },
      { ...now, id: "pay_2", operation_id: "2", session_id: null, asset: "native", reference_type: null, reference_value: null, unallocated_reason: "wrong_asset" },
      { ...now, id: "pay_3", operation_id: "3", session_id: null, asset: "USDC:GA", reference_type: "memo_text", reference_value: "hi", unallocated_reason: "unknown_reference" },
    ]);
  });
});

describe.skipIf(!hasDatabase)("0007 keeps existing payout destinations", () => {
  const db = useTestDatabase("0007");

  test("moves each destination, with its memo, to Stellar testnet", async () => {
    const sql = db.sql();
    await sql`
      insert into accounts (id, name, payout_address, payout_memo_type, payout_memo) values
        ('acct_1', 'With memo', 'GA', 'text', 'hi'), ('acct_2', 'Without memo', 'GB', null, null), ('acct_3', 'None', null, null, null)
    `;
    await migrate(sql, (await loadMigrations()).filter((m) => m.name < "0008"));
    expect([...(await sql`select account_id, network, address, memo_type, memo from payout_destinations order by account_id`)]).toEqual([
      { account_id: "acct_1", network: "stellar:testnet", address: "GA", memo_type: "text", memo: "hi" },
      { account_id: "acct_2", network: "stellar:testnet", address: "GB", memo_type: null, memo: null },
    ]);
  });
});

describe.skipIf(!hasDatabase)("0013 keeps existing API keys", () => {
  const db = useTestDatabase("0013");

  test("they become owner keys, so no integration loses access", async () => {
    const sql = db.sql();
    await sql`insert into accounts (id, name) values ('acct_1', 'Cafe Lima')`;
    await sql`insert into api_keys (id, account_id, key_hash) values ('key_1', 'acct_1', ${"a".repeat(64)})`;
    await migrate(sql, (await loadMigrations()).filter((m) => m.name < "0014"));
    expect([...(await sql`select id, name, scope, revoked_at from api_keys`)]).toEqual([
      { id: "key_1", name: "Initial key", scope: "owner", revoked_at: null },
    ]);
  });
});

describe.skipIf(!hasDatabase)("migrate", () => {
  const db = useTestDatabase();

  test("records each migration once and is a no-op the second time", async () => {
    const sql = db.sql();
    const all = await loadMigrations();
    expect(await migrate(sql, all)).toEqual([]);
    const rows = await sql`select name from schema_migrations order by name`;
    expect(rows.map((r) => r.name)).toEqual(all.map((m) => m.name));
  });

  test("a failing migration is rolled back and not recorded", async () => {
    const sql = db.sql();
    const broken = { name: "9999_broken.sql", sql: "create table half_done (id int); select * from missing_table;" };
    await expect(migrate(sql, [broken])).rejects.toThrow();
    const [table] = await sql`select to_regclass('half_done') as t`;
    expect(table?.t).toBeNull();
    expect(await sql`select 1 from schema_migrations where name = ${broken.name}`).toHaveLength(0);
  });

  test("concurrent runs serialize: each migration is applied exactly once", async () => {
    const sql = db.sql();
    const next = { name: "9000_concurrent.sql", sql: "create table concurrent_probe (id int primary key);" };
    const runs = await Promise.all([migrate(sql, [next]), migrate(sql, [next]), migrate(sql, [next])]);
    expect(runs.filter((applied) => applied.length === 1)).toHaveLength(1);
    expect(runs.filter((applied) => applied.length === 0)).toHaveLength(2);
    expect(await sql`select 1 from schema_migrations where name = ${next.name}`).toHaveLength(1);
  });
});
