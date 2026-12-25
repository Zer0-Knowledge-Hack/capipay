import { PaymentSourceError, type NetworkId, type PayoutChannel, type PreparedPayout } from "@capipay/domain";
import type { PayoutRepository } from "./payout-repository";

const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 60 * 60 * 1000;

/** How long a payout waits after its nth attempt did not pay: 30 s, 1 min, 2 min... up to one hour. */
export function retryDelayMs(attempts: number): number {
  return Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(attempts - 1, 20));
}

export interface PayoutDeps {
  network: NetworkId;
  payouts: PayoutRepository;
  channel: PayoutChannel;
}

export type PayoutStep = "idle" | "sent" | "waiting" | "confirmed" | "retry";

function logUnpaid(payoutId: string, attempt: number, error: string): void {
  console.error(`payout ${payoutId} was not paid (attempt ${attempt}) and will be retried: ${error}`);
}

/**
 * Advances the payouts of one network by one step. It never signs a second transaction for a payout while the
 * first may still be accepted: it stores each one before sending it, and until the network gives a certain
 * answer it only sends that same transaction again. Safe to stop at any point and to run twice at once.
 */
export async function runPayoutStep({ network, payouts, channel }: PayoutDeps): Promise<PayoutStep> {
  const open = await payouts.openAttempt(network);
  if (open) {
    const outcome = await channel.outcome(open);
    if (outcome.kind === "confirmed") {
      await payouts.confirm(open);
      return "confirmed";
    }
    if (outcome.kind === "unknown") {
      if (open.validUntil.getTime() < Date.now()) {
        console.error(`payout ${open.payoutId} is past its deadline without a certain result: the payouts behind it wait`);
      }
      await channel.submit(open.envelope);
      return "waiting";
    }
    const error = outcome.kind === "failed" ? outcome.error : "expired before the network accepted it";
    if (await payouts.release(open, outcome.kind, error, retryDelayMs(open.attempts))) logUnpaid(open.payoutId, open.attempts, error);
    return "retry";
  }

  const due = await payouts.nextDue(network);
  if (!due) return "idle";
  const { attempts, destination, ...order } = due;
  const defer = async (error: string): Promise<PayoutStep> => {
    if (await payouts.defer(due.id, error, retryDelayMs(attempts + 1))) logUnpaid(due.id, attempts + 1, error);
    return "retry";
  };
  if (!destination) return defer("no payout destination on this network");
  const ready = { ...order, destination };
  const previous = await payouts.lastLanded(network);
  let prepared: PreparedPayout;
  try {
    prepared = await channel.prepare(ready, previous);
  } catch (error) {
    // The network could not be read: every payout is affected, so the whole step is tried again.
    if (error instanceof PaymentSourceError) throw error;
    // This payout cannot be signed: it waits, so it never blocks the ones behind it.
    return defer(error instanceof Error ? error.message : String(error));
  }
  // Another sender was faster: what was just signed is dropped, never sent.
  if (!(await payouts.startAttempt(network, ready, prepared))) return "waiting";
  await channel.submit(prepared.envelope);
  return "sent";
}
