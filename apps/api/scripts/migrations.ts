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

/** Arbitrary constant key of the advisory lock that serializes concurrent `migrate` runs. */
const MIGRATE_LOCK_KEY = 7_262_024;

/**
 * Applies the migrations not yet recorded in `schema_migrations` and returns the names it applied.
 * The whole run is one transaction holding a transaction-level advisory lock, so concurrent runs
 * (for example two API instances booting) serialize, the second sees the first's work and applies
 * nothing, and a failing migration leaves nothing behind.
 */
export async function migrate(sql: Sql, migrations: Migration[]): Promise<string[]> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${MIGRATE_LOCK_KEY})`;
    await tx`
      create table if not exists schema_migrations (
        name text primary key,
        applied_at timestamptz not null default now()
      )
    `;
    const applied = new Set((await tx`select name from schema_migrations`).map((row) => row.name as string));
    const done: string[] = [];
    for (const migration of migrations) {
      if (applied.has(migration.name)) continue;
      await tx.unsafe(migration.sql);
      await tx`insert into schema_migrations (name) values (${migration.name})`;
      done.push(migration.name);
    }
    return done;
  });
}
