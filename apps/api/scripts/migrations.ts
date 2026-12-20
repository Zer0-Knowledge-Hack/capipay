import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Sql } from "postgres";

export interface Migration {
  name: string;
  sql: string;
}

const MIGRATIONS_DIR = join(import.meta.dir, "..", "migrations");

/** Reads `migrations/*.sql` in name order. */
export async function loadMigrations(dir = MIGRATIONS_DIR): Promise<Migration[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  return Promise.all(names.map(async (name) => ({ name, sql: await Bun.file(join(dir, name)).text() })));
}

/**
 * Applies the migrations not yet recorded in `schema_migrations`, each in its own transaction,
 * so a failing one leaves nothing behind. Returns the names it applied.
 */
export async function migrate(sql: Sql, migrations: Migration[]): Promise<string[]> {
  await sql`
    create table if not exists schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    )
  `;
  const applied = new Set((await sql`select name from schema_migrations`).map((row) => row.name as string));
  const done: string[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    await sql.begin(async (tx) => {
      await tx.unsafe(migration.sql);
      await tx`insert into schema_migrations (name) values (${migration.name})`;
    });
    done.push(migration.name);
  }
  return done;
}
