// Sends one webhook delivery again. Steps: docs/runbooks/webhooks.md
//   DATABASE_URL=postgres://... bun run resend-webhook msg_...
import postgres, { type Sql } from "postgres";

/**
 * Makes a delivery due again, with a fresh count of attempts. It keeps its ID, so the merchant can tell it is a
 * repeat, and the attempts already made stay on record. A delivery being sent right now is left alone, so that
 * attempt is not lost. It also ends an expired claim: an attempt still running under it is not recorded.
 */
export async function resendDelivery(sql: Sql, id: string): Promise<"due" | "in_flight" | "not_found"> {
  const rows = await sql`
    update webhook_deliveries set status = 'pending', attempts = 0, next_attempt_at = clock_timestamp(), queued_until = null, claimed_until = null
    where id = ${id} and (claimed_until is null or claimed_until <= clock_timestamp()) returning id
  `;
  if (rows.length > 0) return "due";
  const [existing] = await sql`select 1 from webhook_deliveries where id = ${id}`;
  return existing ? "in_flight" : "not_found";
}

async function main(): Promise<void> {
  const [id, ...rest] = process.argv.slice(2);
  if (!id || rest.length > 0) throw new Error("Usage: resend-webhook <delivery id>");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");

  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const outcome = await resendDelivery(sql, id);
    if (outcome === "not_found") throw new Error(`Delivery ${id} was not found`);
    if (outcome === "in_flight") throw new Error(`Delivery ${id} is being sent right now. Try again in a minute.`);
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
