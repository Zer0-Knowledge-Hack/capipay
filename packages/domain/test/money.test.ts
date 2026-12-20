import { describe, expect, test } from "bun:test";
import { DomainError, MAX_AMOUNT, MIN_PAYMENT_AMOUNT, formatUsdc, parsePaymentAmount, parseUsdc } from "../src";

describe("parseUsdc", () => {
  test("reads decimal strings into 7-decimal units", () => {
    expect(parseUsdc("18")).toBe(180_000_000n);
    expect(parseUsdc("18.00")).toBe(180_000_000n);
    expect(parseUsdc("0.50")).toBe(5_000_000n);
    expect(parseUsdc("0.0000001")).toBe(1n);
  });

  test.each(["", " 1", "1 ", "-1", "+1", "1e3", ".5", "5.", "01", "1,5", "0.12345678", "abc"])(
    "rejects %p",
    (input) => {
      expect(() => parseUsdc(input)).toThrow(DomainError);
    },
  );

  test("rejects a whole part longer than any int64 amount before parsing it", () => {
    expect(() => parseUsdc("1".repeat(10_000))).toThrow(DomainError);
  });

  test("rejects amounts that do not fit a signed 64-bit integer", () => {
    expect(parseUsdc("922337203685.4775807")).toBe(2n ** 63n - 1n);
    expect(() => parseUsdc("922337203685.4775808")).toThrow(DomainError);
  });
});

describe("formatUsdc", () => {
  test("keeps at least two decimals and trims the rest", () => {
    expect(formatUsdc(180_000_000n)).toBe("18.00");
    expect(formatUsdc(5_000_000n)).toBe("0.50");
    expect(formatUsdc(1n)).toBe("0.0000001");
    expect(formatUsdc(123_456_700n)).toBe("12.34567");
    expect(formatUsdc(0n)).toBe("0.00");
    expect(formatUsdc(MAX_AMOUNT)).toBe("922337203685.4775807");
  });

  test("round-trips with parseUsdc", () => {
    for (const s of ["0.10", "18.00", "12.345678", "999.9999999"]) {
      expect(formatUsdc(parseUsdc(s))).toBe(s);
    }
  });

  test("rejects negative amounts", () => {
    expect(() => formatUsdc(-1n)).toThrow(DomainError);
  });
});

test("the minimum payment amount is 0.10 USDC", () => {
  expect(MIN_PAYMENT_AMOUNT).toBe(parseUsdc("0.10"));
});

describe("parsePaymentAmount", () => {
  test("accepts 0.10 USDC and more", () => {
    expect(parsePaymentAmount("0.10")).toBe(MIN_PAYMENT_AMOUNT);
    expect(parsePaymentAmount("18.00")).toBe(180_000_000n);
  });

  test.each(["0", "0.09", "0.0999999"])("rejects %p, under the minimum", (input) => {
    expect(() => parsePaymentAmount(input)).toThrow(DomainError);
  });
});
