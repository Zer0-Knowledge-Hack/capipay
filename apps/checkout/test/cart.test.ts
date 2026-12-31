import { expect, test } from "bun:test";
import { lineTotal, linesOf, parseCart, toItems, totalOf, withQuantity, type Product } from "../src/cart";

const variant = (id: string, price: string, max_quantity = 99) => ({ id, name: id, price, list_price: price, max_quantity });
const product = (id: string, variants: Product["variants"]): Product => ({
  id,
  name: id,
  description: "",
  category: null,
  photo_id: null,
  discount_percent: 0,
  variants,
});
const [small, large, soldOut] = [variant("small", "3.825"), variant("large", "5.00", 2), variant("gone", "1.00", 0)];
const products = [product("latte", [small, large]), product("cake", [soldOut])];

test("a quantity stays between nothing and what is left", () => {
  let cart = withQuantity({}, small, 2);
  cart = withQuantity(cart, large, 5);
  expect(cart).toEqual({ small: 2, large: 2 });
  expect(withQuantity(cart, small, 0)).toEqual({ large: 2 });
  expect(withQuantity(cart, small, -1)).toEqual({ large: 2 });
  expect(withQuantity({}, soldOut, 1)).toEqual({});
});

test("a cart holds at most 50 different items, and the ones inside can still change", () => {
  const full = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`v${i}`, 1]));
  expect(withQuantity(full, small, 1)).toBe(full);
  expect(withQuantity(full, variant("v0", "1.00"), 3).v0).toBe(3);
});

test("the total is exact, and counts only what can still be bought", () => {
  const lines = linesOf(products, { large: 9, small: 2, gone: 1, unknown: 4 });
  expect(toItems(lines)).toEqual([
    { variant_id: "small", quantity: 2 },
    { variant_id: "large", quantity: 2 },
  ]);
  expect(totalOf(lines)).toBe("17.65");
  expect(totalOf([])).toBe("0.00");
});

test("a saved cart that is broken is an empty one", () => {
  expect(parseCart('{"small":2}')).toEqual({ small: 2 });
  for (const bad of [null, "", "[1]", "null", "x", '{"small":-1}', '{"small":"2"}', '{"small":1.5}', '{"small":100}'])
    expect(parseCart(bad)).toEqual({});
});

test("a line of a payment shows what it adds up to", () => {
  expect(lineTotal({ unit_price: "3.60", quantity: 3 })).toBe("10.80");
});
