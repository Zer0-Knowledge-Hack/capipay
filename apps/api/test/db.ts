import { afterAll, beforeAll } from "bun:test";
import postgres, { type Sql } from "postgres";
import { loadMigrations, migrate } from "../scripts/migrations";

const url = process.env.TEST_DATABASE_URL;

/**
 * Integration tests need Postgres (`docker compose -f apps/api/compose.yaml up -d`).
 * Locally they are skipped with a warning when TEST_DATABASE_URL is unset; in CI they fail instead.
 */
export const hasDatabase = url !== undefined && url !== "";
if (!hasDatabase) {
  if (process.env.CI) throw new Error("TEST_DATABASE_URL is required in CI");
  console.warn("TEST_DATABASE_URL is unset: skipping the Postgres integration tests");
}

/**
 * A fresh schema with every migration applied, dropped after the file's tests.
 * `before` stops at that migration, to test what it does to rows that already exist.
 */
export function useTestDatabase(before?: string): { sql: () => Sql } {
  const schema = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  let sql: Sql | undefined;
  beforeAll(async () => {
    if (!hasDatabase) return;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create schema ${schema}`);
    await admin.end();
    sql = postgres(url!, { max: 4, onnotice: () => {}, connection: { search_path: schema } });
    await migrate(
      sql,
      (await loadMigrations()).filter((m) => before === undefined || m.name < before),
    );
  });
  afterAll(async () => {
    if (!sql) return;
    await sql.unsafe(`drop schema ${schema} cascade`);
    await sql.end();
  });
  return {
    sql: () => {
      if (!sql) throw new Error("The test database is not ready");
      return sql;
    },
  };
}
