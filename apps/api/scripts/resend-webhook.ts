// Sends one webhook delivery again. Steps: docs/runbooks/webhooks.md
//   DATABASE_URL=postgres://... bun run resend-webhook msg_...
import postgres, { type Sql } from "postgres";

/**
 * Makes a delivery due again, with a fresh count of attempts. It keeps its ID, so the merchant can tell it is a
 * repeat, and the attempts already made stay on record. False when there is no such delivery.
 */
export async function resendDelivery(sql: Sql, id: string): Promise<boolean> {
  const rows = await sql`
    update webhook_deliveries set status = 'pending', attempts = 0, next_attempt_at = clock_timestamp(), queued_until = null
    where id = ${id} returning id
  `;
  return rows.length > 0;
}

async function main(): Promise<void> {
  const [id, ...rest] = process.argv.slice(2);
  if (!id || rest.length > 0) throw new Error("Usage: resend-webhook <delivery id>");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");

  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    if (!(await resendDelivery(sql, id))) throw new Error(`Delivery ${id} was not found`);
    console.log(`Delivery ${id} is due again. It is sent within a few seconds.`);
  } finally {
    await sql.end();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
