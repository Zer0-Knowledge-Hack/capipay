// Applies pending migrations: DATABASE_URL=postgres://... bun run migrate
import postgres from "postgres";
import { loadMigrations, migrate } from "./migrations";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const applied = await migrate(sql, await loadMigrations());
  console.log(applied.length > 0 ? `Applied: ${applied.join(", ")}` : "Nothing to apply");
} finally {
  await sql.end();
}
