import { describe, expect, test } from "bun:test";
import { DomainError, fromTokenUnits, isNetworkId, parseUsdc, toTokenUnits } from "../src";

describe("isNetworkId (CAIP-2)", () => {
  test.each(["stellar:testnet", "eip155:8453", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"])("accepts %p", (id) => {
    expect(isNetworkId(id)).toBe(true);
  });

  test.each(["", "testnet", "stellar:", ":testnet", "Stellar:testnet", "eip155:84 53", "eip155:1:2", "ab:1", `eip155:${"1".repeat(33)}`])(
    "rejects %p",
    (id) => {
      expect(isNetworkId(id)).toBe(false);
    },
  );
});

describe("token units", () => {
  test("7 decimals (Stellar) are the internal unit", () => {
    expect(fromTokenUnits(180_000_000n, 7)).toBe(parseUsdc("18.00"));
    expect(toTokenUnits(parseUsdc("18.00"), 7)).toBe(180_000_000n);
  });

  test("6 decimals (USDC on most EVM networks and Solana)", () => {
    expect(fromTokenUnits(18_000_000n, 6)).toBe(parseUsdc("18.00"));
    expect(toTokenUnits(parseUsdc("18.00"), 6)).toBe(18_000_000n);
  });

  test("18 decimals: what does not fit in 7 decimals is rounded down, never credited", () => {
    expect(fromTokenUnits(18n * 10n ** 18n, 18)).toBe(parseUsdc("18.00"));
    expect(fromTokenUnits(18n * 10n ** 18n - 1n, 18)).toBe(parseUsdc("17.9999999"));
    expect(toTokenUnits(parseUsdc("18.00"), 18)).toBe(18n * 10n ** 18n);
  });

  test("a requested amount rounds up, so paying it exactly covers the session", () => {
    const amount = parseUsdc("1.0000001");
    const asked = toTokenUnits(amount, 6);
    expect(asked).toBe(1_000_001n);
    expect(fromTokenUnits(asked, 6)).toBeGreaterThanOrEqual(amount);
  });

  test.each([-1, 1.5, 37, Number.NaN])("rejects %p decimals", (decimals) => {
    expect(() => fromTokenUnits(1n, decimals)).toThrow(DomainError);
    expect(() => toTokenUnits(1n, decimals)).toThrow(DomainError);
  });

  test("rejects negative amounts", () => {
    expect(() => fromTokenUnits(-1n, 6)).toThrow(DomainError);
    expect(() => toTokenUnits(-1n, 6)).toThrow(DomainError);
  });
});
