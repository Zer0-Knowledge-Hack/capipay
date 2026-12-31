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

/** A line `-- Manual steps: ...` in a migration makes a deployment wait until a person approves it. Returns null without one. */
function manualSteps({ sql }: Migration): string | null {
  const mark = /^[ \t]*--[ \t]*manual steps\b:?(.*)$/im.exec(sql);
  return mark && (mark[1]!.trim() || "see the file");
}

/** Fails if a deployment must not go on. `pending` are the migrations it would apply. */
function assertDeployable(migrations: Migration[], applied: Set<string>, pending: Migration[], approved: string[]): void {
  const known = new Set(migrations.map((m) => m.name));
  const ahead = [...applied].filter((name) => !known.has(name)).sort();
  if (ahead.length > 0) {
    throw new Error(`The database has migrations that this version does not: ${ahead.join(", ")}. Deploying it would put an older API back`);
  }
  for (const migration of pending) {
    const steps = manualSteps(migration);
    if (steps !== null && !approved.includes(migration.name)) throw new Error(`${migration.name} needs manual steps: ${steps}`);
  }
}

/** Arbitrary constant key of the advisory lock that serializes concurrent `migrate` runs. */
const MIGRATE_LOCK_KEY = 7_262_024;

/**
 * Applies the migrations not yet recorded in `schema_migrations` and returns the names it applied.
 * The whole run is one transaction holding a transaction-level advisory lock, so concurrent runs
 * (for example two API instances booting) serialize, the second sees the first's work and applies
 * nothing, and a failing migration leaves nothing behind.
 *
 * With `deploy`, it applies nothing if the database is ahead of `migrations`, or if one of them has
 * manual steps and its name is not in `approved`.
 */
export async function migrate(sql: Sql, migrations: Migration[], deploy?: { approved: string[] }): Promise<string[]> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${MIGRATE_LOCK_KEY})`;
    await tx`
      create table if not exists schema_migrations (
        name text primary key,
        applied_at timestamptz not null default now()
      )
    `;
    const applied = new Set((await tx`select name from schema_migrations`).map((row) => row.name as string));
    const pending = migrations.filter((m) => !applied.has(m.name));
    if (deploy) assertDeployable(migrations, applied, pending, deploy.approved);
    const done: string[] = [];
    for (const migration of pending) {
      await tx.unsafe(migration.sql);
      await tx`insert into schema_migrations (name) values (${migration.name})`;
      done.push(migration.name);
    }
    return done;
  });
}
