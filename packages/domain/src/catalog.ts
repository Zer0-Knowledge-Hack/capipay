import { DomainError } from "./errors";
import { formatUsdc, MAX_AMOUNT, MIN_PAYMENT_AMOUNT } from "./money";

export const MAX_DISCOUNT_PERCENT = 90;
export const MAX_CART_LINES = 50;
export const MAX_ITEM_QUANTITY = 99;

/** The price after a discount, rounded down to USDC's smallest unit. */
export function discounted(price: bigint, percent: number): bigint {
  if (!Number.isInteger(percent) || percent < 0 || percent > MAX_DISCOUNT_PERCENT) {
    throw new DomainError("invalid_discount", `A discount is a whole number from 0 to ${MAX_DISCOUNT_PERCENT}`);
  }
  return (price * BigInt(100 - percent)) / 100n;
}

/** What a cart costs: the amount of its only payment. */
export function cartTotal(lines: { unitPrice: bigint; quantity: number }[]): bigint {
  if (lines.length === 0 || lines.length > MAX_CART_LINES) {
    throw new DomainError("invalid_cart", `A cart has from 1 to ${MAX_CART_LINES} different items`);
  }
  let total = 0n;
  for (const { unitPrice, quantity } of lines) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
      throw new DomainError("invalid_cart", `Each quantity is a whole number from 1 to ${MAX_ITEM_QUANTITY}`);
    }
    total += unitPrice * BigInt(quantity);
  }
  if (total < MIN_PAYMENT_AMOUNT) throw new DomainError("invalid_amount", `Payment amounts start at ${formatUsdc(MIN_PAYMENT_AMOUNT)} USDC`);
  if (total > MAX_AMOUNT) throw new DomainError("invalid_amount", "The cart is too expensive for one payment");
  return total;
}
