import { expect, test } from "bun:test";
import { cartTotal, discounted, parseUsdc } from "../src";

test("a discount is exact to 7 decimals and never rounds in favor of the seller", () => {
  expect(discounted(parseUsdc("4.50"), 15)).toBe(parseUsdc("3.825"));
  expect(discounted(parseUsdc("10.00"), 0)).toBe(parseUsdc("10.00"));
  expect(discounted(1n, 50)).toBe(0n);
  for (const percent of [-1, 91, 1.5, Number.NaN]) {
    expect(() => discounted(100n, percent)).toThrow(expect.objectContaining({ code: "invalid_discount" }));
  }
});

test("a cart adds up its lines, and refuses quantities that make no sense", () => {
  expect(
    cartTotal([
      { unitPrice: parseUsdc("4.50"), quantity: 2 },
      { unitPrice: parseUsdc("0.25"), quantity: 3 },
    ]),
  ).toBe(parseUsdc("9.75"));
  const line = (quantity: number) => ({ unitPrice: parseUsdc("1.00"), quantity });
  for (const lines of [[], [line(0)], [line(-1)], [line(1.5)], [line(100)], Array(51).fill(line(1))]) {
    expect(() => cartTotal(lines)).toThrow(expect.objectContaining({ code: "invalid_cart" }));
  }
  expect(() => cartTotal([{ unitPrice: parseUsdc("0.09"), quantity: 1 }])).toThrow(expect.objectContaining({ code: "invalid_amount" }));
  expect(() => cartTotal([{ unitPrice: 2n ** 62n, quantity: 2 }])).toThrow(expect.objectContaining({ code: "invalid_amount" }));
});
