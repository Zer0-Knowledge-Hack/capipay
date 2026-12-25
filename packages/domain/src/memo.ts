import type { PaymentReference } from "./reconcile";

/** Returns `length` cryptographically secure random bytes. Injected so tests stay deterministic. */
export type RandomBytes = (length: number) => Uint8Array;

/**
 * Memos are Stellar `MEMO_ID` values (uint64). We keep the top bit clear so every
 * memo also fits a signed Postgres `bigint`. Zero is reserved: some wallets read it as "no memo".
 */
export const MAX_MEMO_ID = 2n ** 63n - 1n;

export function isValidMemoId(memo: bigint): boolean {
  return memo >= 1n && memo <= MAX_MEMO_ID;
}

/** The reference of a session paid with this `MEMO_ID`. */
export function memoReference(memo: bigint): PaymentReference {
  return { type: "memo_id", value: memo.toString() };
}

/** Draws a random memo. Uniqueness is enforced by the database; the caller retries on a collision. */
export function generateMemoId(randomBytes: RandomBytes): bigint {
  for (;;) {
    const bytes = randomBytes(8);
    if (bytes.length !== 8) throw new Error(`randomBytes returned ${bytes.length} bytes, expected 8`);
    let value = 0n;
    for (const byte of bytes) value = (value << 8n) | BigInt(byte);
    value &= MAX_MEMO_ID;
    if (value !== 0n) return value;
  }
}
