import { describe, expect, test } from "bun:test";
import { loadMigrations, migrate } from "../scripts/migrations";
import { hasDatabase, useTestDatabase } from "./db";

test("migrations are loaded in name order", async () => {
  const names = (await loadMigrations()).map((m) => m.name);
  expect(names.length).toBeGreaterThan(0);
  expect(names).toEqual([...names].sort());
  expect(names[0]).toBe("0001_accounts_stores.sql");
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
