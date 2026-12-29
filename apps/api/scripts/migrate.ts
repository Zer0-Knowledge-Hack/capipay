// Applies pending migrations: DATABASE_URL=postgres://... bun run migrate
// The deployment workflow adds --deploy, which stops at a migration with manual steps unless
// APPROVED_MIGRATIONS names it. See docs/runbooks/testnet-deployment.md.
import postgres from "postgres";
import { loadMigrations, migrate } from "./migrations";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const approved = (process.env.APPROVED_MIGRATIONS ?? "").split(/[\s,]+/).filter(Boolean);
  const deploy = process.argv.includes("--deploy") ? { approved } : undefined;
  const applied = await migrate(sql, await loadMigrations(), deploy);
  console.log(applied.length > 0 ? `Applied: ${applied.join(", ")}` : "Nothing to apply");
} finally {
  await sql.end();
}
