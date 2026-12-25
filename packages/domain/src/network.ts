import { DomainError } from "./errors";
import { USDC_DECIMALS } from "./money";

/** A CAIP-2 network ID: `stellar:testnet`, `eip155:8453`. */
export type NetworkId = `${string}:${string}`;

const CAIP2 = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;

export function isNetworkId(value: string): value is NetworkId {
  return CAIP2.test(value);
}

/** A token CapiPay accepts on one network. */
export interface Token {
  network: NetworkId;
  /** For display only. Anyone can issue a token called "USDC": `asset` is what identifies it. */
  symbol: string;
  /** Decimals of the token's own unit on this network. */
  decimals: number;
  /** On-chain identity in the network's own form: `CODE:ISSUER` on Stellar, a contract address or mint elsewhere. */
  asset: string;
}

const MAX_TOKEN_DECIMALS = 36;

function check(amount: bigint, decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_TOKEN_DECIMALS) {
    throw new DomainError("invalid_asset", `Token decimals must be a whole number from 0 to ${MAX_TOKEN_DECIMALS}`);
  }
  if (amount < 0n) throw new DomainError("invalid_amount", "Token amounts are never negative");
}

/** Received token units to 7-decimal units. Rounds down: a fraction too small to record is not credited. */
export function fromTokenUnits(units: bigint, decimals: number): bigint {
  check(units, decimals);
  return decimals <= USDC_DECIMALS ? units * 10n ** BigInt(USDC_DECIMALS - decimals) : units / 10n ** BigInt(decimals - USDC_DECIMALS);
}

/** 7-decimal units to the token units to ask for. Rounds up, so paying exactly this always covers `amount`. */
export function toTokenUnits(amount: bigint, decimals: number): bigint {
  check(amount, decimals);
  if (decimals >= USDC_DECIMALS) return amount * 10n ** BigInt(decimals - USDC_DECIMALS);
  const step = 10n ** BigInt(USDC_DECIMALS - decimals);
  return (amount + step - 1n) / step;
}
