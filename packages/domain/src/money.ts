import { DomainError } from "./errors";

/** USDC on Stellar has 7 decimals. Amounts are always integers in that unit, never floats. */
export const USDC_DECIMALS = 7;
const SCALE = 10n ** BigInt(USDC_DECIMALS);

/** Stellar amounts and Postgres `bigint` are signed 64-bit integers. */
export const MAX_AMOUNT = 2n ** 63n - 1n;

/** Smallest amount a link or session may ask for, and the dust threshold: 0.10 USDC. */
export const MIN_PAYMENT_AMOUNT = SCALE / 10n;

const DECIMAL = /^(0|[1-9]\d*)(?:\.(\d{1,7}))?$/;

/** Parses a decimal string such as `"18.00"` into 7-decimal units. */
export function parseUsdc(input: string): bigint {
  const match = DECIMAL.exec(input);
  if (!match) throw new DomainError("invalid_amount", `Not a USDC amount with up to ${USDC_DECIMALS} decimals: "${input}"`);
  const whole = BigInt(match[1] ?? "0");
  const fraction = BigInt((match[2] ?? "").padEnd(USDC_DECIMALS, "0"));
  const amount = whole * SCALE + fraction;
  if (amount > MAX_AMOUNT) throw new DomainError("invalid_amount", `USDC amount is too large: "${input}"`);
  return amount;
}

/** Formats 7-decimal units as a decimal string with at least two decimals: `180000000n` → `"18.00"`. */
export function formatUsdc(amount: bigint): string {
  if (amount < 0n) throw new DomainError("invalid_amount", "USDC amounts are never negative");
  const whole = amount / SCALE;
  const fraction = (amount % SCALE).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${fraction}`;
}
