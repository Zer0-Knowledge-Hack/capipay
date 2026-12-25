import { settle, type Balance, type NetworkId, type Posting, type Settlement } from "@capipay/domain";
import type { TransactionSql } from "postgres";
import { newId } from "./auth";

export interface LedgerTransaction {
  kind: "receipt" | "settlement" | "payout";
  network: NetworkId;
  asset: string;
  paymentId?: string;
  payoutId?: string;
  postings: Posting[];
}

/** Writes one balanced movement. Always inside the database transaction of whatever caused it. */
export async function postLedger(tx: TransactionSql, t: LedgerTransaction): Promise<void> {
  const [row] = await tx<{ id: string }[]>`
    insert into ledger_transactions (kind, network, asset, payment_id, payout_id)
    values (${t.kind}, ${t.network}, ${t.asset}, ${t.paymentId ?? null}, ${t.payoutId ?? null})
    returning id
  `;
  for (const p of t.postings) {
    await tx`
      insert into ledger_entries (transaction_id, account, owner_id, amount)
      values (${row!.id}, ${p.account}, ${p.owner}, ${p.amount.toString()})
    `;
  }
}

/**
 * Settles a session that has just been paid: one payout per network and asset it was paid with. If it cannot be
 * settled, it gets no payout and is marked in `settlement_failures`.
 */
export async function settleSession(tx: TransactionSql, session: { id: string; accountId: string; amount: bigint }): Promise<void> {
  const rows = await tx<{ network: NetworkId; asset: string; held: string }[]>`
    select t.network, t.asset, (-sum(e.amount))::text as held
    from ledger_entries e join ledger_transactions t on t.id = e.transaction_id
    where e.account = 'session_held' and e.owner_id = ${session.id}
    group by t.network, t.asset order by t.network, t.asset
  `;
  const held: Balance[] = rows.map((r) => ({ network: r.network, asset: r.asset, amount: BigInt(r.held) }));
  let settlements: Settlement[];
  try {
    settlements = settle({ sessionId: session.id, accountId: session.accountId, amount: session.amount, held });
  } catch (error) {
    // The ledger misses part of this session, for example a payment recorded by a Worker older than the ledger.
    // Failing here would undo the payment and stop detection for every merchant, so the money stays held instead.
    console.error(`session ${session.id} is paid but was not settled: it needs a manual review`, error);
    const reason = error instanceof Error ? error.message : String(error);
    await tx`insert into settlement_failures (session_id, reason) values (${session.id}, ${reason}) on conflict do nothing`;
    return;
  }
  for (const s of settlements) {
    const payoutId = newId("po");
    await tx`
      insert into payouts (id, session_id, account_id, network, asset, gross, fee, net)
      values (${payoutId}, ${session.id}, ${session.accountId}, ${s.network}, ${s.asset}, ${s.gross.toString()}, ${s.fee.toString()}, ${s.net.toString()})
    `;
    await postLedger(tx, { kind: "settlement", network: s.network, asset: s.asset, payoutId, postings: s.postings });
  }
}
