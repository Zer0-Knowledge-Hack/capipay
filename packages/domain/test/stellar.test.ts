import { describe, expect, test } from "bun:test";
import { DomainError, isValidAccountId, parsePayoutDestination, stellarAssetId, type PayoutMemo } from "../src";

// Circle's testnet USDC issuer: a real, valid account ID.
const VALID = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const swapChar = (s: string, index: number, char: string) => s.slice(0, index) + char + s.slice(index + 1);

describe("isValidAccountId", () => {
  test("accepts a real account ID", () => {
    expect(isValidAccountId(VALID)).toBe(true);
  });

  test("rejects a one-character typo (checksum)", () => {
    const typo = swapChar(VALID, 20, VALID[20] === "A" ? "B" : "A");
    expect(isValidAccountId(typo)).toBe(false);
  });

  test("rejects a wrong length", () => {
    expect(isValidAccountId(VALID.slice(0, 55))).toBe(false);
    expect(isValidAccountId(`${VALID}A`)).toBe(false);
  });

  test("rejects other key types with the same body (seed, muxed)", () => {
    expect(isValidAccountId(`S${VALID.slice(1)}`)).toBe(false);
    expect(isValidAccountId(`M${VALID.slice(1)}`)).toBe(false);
  });

  test("rejects lowercase and junk", () => {
    expect(isValidAccountId(VALID.toLowerCase())).toBe(false);
    expect(isValidAccountId("")).toBe(false);
    expect(isValidAccountId(" ".repeat(56))).toBe(false);
  });
});

describe("parsePayoutDestination", () => {
  test("accepts an address without a memo", () => {
    expect(parsePayoutDestination({ address: VALID })).toEqual({ address: VALID, memo: null });
  });

  test("accepts a valid id memo unchanged", () => {
    expect(parsePayoutDestination({ address: VALID, memo: { type: "id", value: "18446744073709551615" } })).toEqual({
      address: VALID,
      memo: { type: "id", value: "18446744073709551615" },
    });
  });

  test("accepts an id memo of 0", () => {
    expect(parsePayoutDestination({ address: VALID, memo: { type: "id", value: "0" } }).memo).toEqual({ type: "id", value: "0" });
  });

  test("accepts a text memo up to 28 bytes", () => {
    const value = "x".repeat(28);
    expect(parsePayoutDestination({ address: VALID, memo: { type: "text", value } }).memo).toEqual({ type: "text", value });
  });

  const invalidMemos: Array<[string, PayoutMemo]> = [
    ["an id memo over uint64", { type: "id", value: "18446744073709551616" }],
    ["an id memo with a leading zero", { type: "id", value: "012" }],
    ["a negative id memo", { type: "id", value: "-1" }],
    ["a decimal id memo", { type: "id", value: "1.5" }],
    ["an empty text memo", { type: "text", value: "" }],
    ["a text memo over 28 bytes", { type: "text", value: "x".repeat(29) }],
    ["a text memo over 28 bytes in UTF-8", { type: "text", value: "ñ".repeat(15) }],
    ["a text memo with a lone surrogate", { type: "text", value: "ab\ud800" }],
    ["a memo of an unknown type", { type: "hash", value: "abc" } as unknown as PayoutMemo],
    ["a memo with no type", { value: "abc" } as unknown as PayoutMemo],
    ["an id memo whose value is a number", { type: "id", value: 5 } as unknown as PayoutMemo],
    ["a text memo whose value is missing", { type: "text" } as unknown as PayoutMemo],
  ];

  for (const [name, memo] of invalidMemos) {
    test(`rejects ${name}`, () => {
      expect(() => parsePayoutDestination({ address: VALID, memo })).toThrow(DomainError);
      try {
        parsePayoutDestination({ address: VALID, memo });
      } catch (error) {
        expect((error as DomainError).code).toBe("invalid_memo");
      }
    });
  }

  test("rejects an invalid address", () => {
    try {
      parsePayoutDestination({ address: swapChar(VALID, 5, "A") === VALID ? swapChar(VALID, 5, "B") : swapChar(VALID, 5, "A") });
      throw new Error("expected a DomainError");
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe("invalid_address");
    }
  });
});

test("a Stellar asset ID is CODE:ISSUER, so a fake USDC never equals the real one", () => {
  expect(stellarAssetId({ code: "USDC", issuer: "GA" })).toBe("USDC:GA");
  expect(stellarAssetId({ code: "USDC", issuer: "GB" })).not.toBe(stellarAssetId({ code: "USDC", issuer: "GA" }));
});
