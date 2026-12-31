import { formatUsdc, MAX_CART_LINES, parseUsdc } from "@capipay/domain";

// Shared with the merchant app: a cashier fills a cart the same way as a buyer.

export interface Variant {
  id: string;
  name: string;
  price: string;
  /** Without the discount. */
  list_price: string;
  /** What can be bought now. 0: sold out. */
  max_quantity: number;
}
export interface Product {
  id: string;
  name: string;
  description: string;
  category: string | null;
  photo_id: string | null;
  discount_percent: number;
  variants: Variant[];
}
export interface Shop {
  store: { id: string; name: string; business: string; country: string | null /** Missing in an older API. */; description?: string };
  products: Product[];
}

/** Quantity of each variant. */
export type Cart = Readonly<Record<string, number>>;
export interface CartLine {
  product: Product;
  variant: Variant;
  quantity: number;
}

export function withQuantity(cart: Cart, variant: Variant, quantity: number): Cart {
  const { [variant.id]: _, ...rest } = cart;
  const allowed = Math.min(Math.max(0, quantity), variant.max_quantity);
  if (allowed === 0) return rest;
  if (!(variant.id in cart) && Object.keys(cart).length >= MAX_CART_LINES) return cart;
  return { ...cart, [variant.id]: allowed };
}

/** The lines that can be bought now, in the order of the shop: what is gone is left out and what is short is lowered. */
export function linesOf(products: Product[], cart: Cart): CartLine[] {
  return products.flatMap((product) =>
    product.variants.flatMap((variant) => {
      const quantity = Math.min(cart[variant.id] ?? 0, variant.max_quantity);
      return quantity > 0 ? [{ product, variant, quantity }] : [];
    }),
  );
}

export const totalOf = (lines: CartLine[]): string =>
  formatUsdc(lines.reduce((sum, { variant, quantity }) => sum + parseUsdc(variant.price) * BigInt(quantity), 0n));

/** What one line of a payment adds up to. */
export const lineTotal = ({ unit_price, quantity }: { unit_price: string; quantity: number }): string =>
  formatUsdc(parseUsdc(unit_price) * BigInt(quantity));

export const toItems = (lines: CartLine[]) => lines.map(({ variant, quantity }) => ({ variant_id: variant.id, quantity }));

/** Reads a saved cart. Anything that is not one is an empty cart. */
export function parseCart(saved: string | null): Cart {
  try {
    const value: unknown = JSON.parse(saved ?? "{}");
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, n]) => Number.isInteger(n) && n > 0 && n < 100)) as Cart;
  } catch {
    return {};
  }
}
