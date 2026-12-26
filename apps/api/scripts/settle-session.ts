// Settles a paid session that is waiting for a manual review. Steps: docs/runbooks/manual-settlement.md
//   DATABASE_URL=postgres://... bun run settle-session cs_...           prints what it would write
//   DATABASE_URL=postgres://... bun run settle-session cs_... --write   writes it
import { parseArgs } from "node:util";
import { formatUsdc, receiptPostings, type NetworkId } from "@capipay/domain";
import postgres, { type Sql } from "postgres";
import { postLedger, settleSession } from "../src/ledger";

export interface SettlementReport {
  /** Payments of the session that the ledger did not have. */
  receipts: { paymentId: string; network: NetworkId; asset: string; amount: bigint }[];
  payouts: { network: NetworkId; asset: string; gross: bigint; fee: bigint; net: bigint }[];
}

/** Thrown to undo a run that must not write. */
class Undo extends Error {}

/**
 * Adds the receipts a reviewed session is missing in the ledger, then settles it, in one transaction. Without
 * `write` it does the same work and undoes it, so the report is what a real run would write. Throws, and
 * writes nothing, if the session cannot be settled.
 */
export async function settleReviewedSession(sql: Sql, sessionId: string, { write }: { write: boolean }): Promise<SettlementReport> {
  const report: SettlementReport = { receipts: [], payouts: [] };
  try {
    await sql.begin(async (tx) => {
      // The same lock the watcher takes to record a payment: one run at a time, and no payment in between.
      const [session] = await tx<{ account_id: string; status: string; amount: string }[]>`
        select account_id, status, amount from checkout_sessions where id = ${sessionId} for update
      `;
      if (!session) throw new Error(`Session ${sessionId} was not found`);
      // Its own statement, after the lock: it sees what a run that had the lock before wrote.
      const [review] = await tx<{ paid_out: boolean; marked: boolean }[]>`
        select exists (select 1 from payouts where session_id = ${sessionId}) as paid_out,
               exists (select 1 from settlement_failures where session_id = ${sessionId}) as marked
      `;
      if (review!.paid_out) throw new Error(`Session ${sessionId} already has a payout`);
      if (session.status !== "paid") throw new Error(`Session ${sessionId} is ${session.status}, not paid`);
      if (!review!.marked) throw new Error(`Session ${sessionId} is not marked for review in settlement_failures`);

      const missing = await tx<{ id: string; network: NetworkId; asset: string; amount: string }[]>`
        select p.id, p.network, p.asset, p.amount from payments p
        where p.session_id = ${sessionId}
          and not exists (select 1 from ledger_transactions t where t.kind = 'receipt' and t.payment_id = p.id)
        order by p.settled_at, p.id
      `;
      for (const { id: paymentId, network, asset, amount } of missing) {
        const receipt = { paymentId, network, asset, amount: BigInt(amount) };
        await postLedger(tx, { kind: "receipt", network, asset, paymentId, postings: receiptPostings(receipt.amount, sessionId) });
        report.receipts.push(receipt);
      }

      const [ledger] = await tx<{ held: string }[]>`
        select coalesce(-sum(amount), 0)::text as held from ledger_entries where account = 'session_held' and owner_id = ${sessionId}
      `;
      const amount = BigInt(session.amount);
      await settleSession(tx, { id: sessionId, accountId: session.account_id, amount });
      const payouts = await tx<{ network: NetworkId; asset: string; gross: string; fee: string; net: string }[]>`
        select network, asset, gross, fee, net from payouts where session_id = ${sessionId} order by network, asset
      `;
      if (payouts.length === 0) {
        throw new Error(
          `Session ${sessionId} was not settled: with every payment in the database it holds ` +
            `${formatUsdc(BigInt(ledger!.held))} of ${formatUsdc(amount)}. Nothing was written`,
        );
      }
      for (const p of payouts) report.payouts.push({ ...p, gross: BigInt(p.gross), fee: BigInt(p.fee), net: BigInt(p.net) });

      // The ledger checks its balance at commit, which a preview never reaches.
      await tx`set constraints all immediate`;
      if (!write) throw new Undo();
    });
  } catch (error) {
    if (!(error instanceof Undo)) throw error;
  }
  return report;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: "boolean", default: false } } });
  const [sessionId] = positionals;
  if (!sessionId || positionals.length > 1) throw new Error("Usage: settle-session <session id> [--write]");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");

  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const { receipts, payouts } = await settleReviewedSession(sql, sessionId, { write: values.write });
    console.log(`Session ${sessionId}`);
    for (const r of receipts) console.log(`  receipt  ${r.paymentId}: ${formatUsdc(r.amount)} (${r.network}, ${r.asset})`);
    for (const p of payouts) {
      console.log(`  payout   gross ${formatUsdc(p.gross)}, fee ${formatUsdc(p.fee)}, net ${formatUsdc(p.net)} (${p.network}, ${p.asset})`);
    }
    console.log(values.write ? "Written." : "Nothing was written. Run it again with --write to write this.");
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
