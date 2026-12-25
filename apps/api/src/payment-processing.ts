import { assertTransition, reconcile, type NetworkId, type PaymentPage, type SessionStatus, type Token } from "@capipay/domain";
import type { PaymentRepository } from "./payment-repository";

export interface ProcessDeps {
  /** The network the pages come from. */
  network: NetworkId;
  payments: PaymentRepository;
  accepted: readonly Token[];
}

export interface ProcessResult {
  applied: number;
  unallocated: number;
  ignored: number;
  duplicates: number;
  expired: number;
}

/** The statuses the sweep moves to `expired`. Checked against the state machine, not assumed. */
const SWEPT: SessionStatus[] = ["created", "pending", "partially_paid"];

/**
 * One watcher tick over one page: reconcile every payment first, then sweep expired sessions
 * against the page's watermark (network time), so a payment not read yet is never recorded as late.
 */
export async function processPage(deps: ProcessDeps, page: PaymentPage): Promise<ProcessResult> {
  const result: ProcessResult = { applied: 0, unallocated: 0, ignored: 0, duplicates: 0, expired: 0 };
  for (const payment of page.payments) {
    const outcome = await deps.payments.recordPayment(payment, (session) => reconcile({ payment, session, accepted: deps.accepted }));
    if (outcome === "applied") result.applied++;
    else if (outcome === "unallocated") result.unallocated++;
    else if (outcome === "ignored") result.ignored++;
    else result.duplicates++;
  }
  for (const status of SWEPT) assertTransition(status, "expired");
  result.expired = await deps.payments.expireSessions(deps.network, page.watermark);
  return result;
}
