import type { SessionStatus } from "@capipay/domain";

const DONE: readonly SessionStatus[] = ["paid", "refunded", "partially_refunded"];
const EXPIRED: readonly SessionStatus[] = ["expired", "late_payment"];

/** Milliseconds until the screen asks for the charge again, or null when it is over. A payment can arrive after the charge expired. */
export function nextCheck(status: SessionStatus): number | null {
  if (DONE.includes(status)) return null;
  return EXPIRED.includes(status) ? 15_000 : 4000;
}
