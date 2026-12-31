import { cartTotal, discounted, formatUsdc, MAX_CART_LINES, MAX_ITEM_QUANTITY } from "@capipay/domain";
import { z } from "zod";
import { ApiError } from "./app";
import type { CatalogRepository, Offer } from "./catalog-repository";
import type { SessionItem } from "./session-repository";

// `cartTotal` checks these limits, so `meta` only describes them and the API answers the same errors.
const quantity = z.number().meta({ type: "integer", minimum: 1, maximum: MAX_ITEM_QUANTITY });
export const cartBody = z
  .array(z.object({ variant_id: z.string().max(64), quantity }))
  .max(MAX_CART_LINES)
  .meta({ minItems: 1 });
export type Cart = z.infer<typeof cartBody>;

/** The discount that applies at this moment, and the price with it. */
export function currentPrice(offer: Offer, now: Date): { percent: number; price: bigint } {
  const percent = offer.discountEndsAt === null || offer.discountEndsAt > now ? offer.discountPercent : 0;
  return { percent, price: discounted(offer.price, percent) };
}

/** What the cart costs in this store now. The client's own prices are never used. */
export async function priceCart(
  catalog: CatalogRepository,
  { accountId, storeId, cart, now }: { accountId: string; storeId: string; cart: Cart; now: Date },
): Promise<{ amount: bigint; items: SessionItem[] }> {
  const ids = cart.map((line) => line.variant_id);
  if (new Set(ids).size !== ids.length) throw new ApiError(422, "invalid_cart", "Each item goes once, with its quantity");
  const offers = new Map((await catalog.listOffers(accountId, storeId, ids)).map((offer) => [offer.variantId, offer]));
  const lines = cart.map(({ variant_id, quantity }) => {
    const offer = offers.get(variant_id);
    if (!offer) throw new ApiError(422, "item_unavailable", "This store does not sell one of the items now");
    return { offer, quantity, unitPrice: currentPrice(offer, now).price };
  });
  return {
    amount: cartTotal(lines),
    items: lines.map(({ offer, quantity, unitPrice }) => ({
      product_id: offer.productId,
      variant_id: offer.variantId,
      name: offer.name,
      variant_name: offer.variantName,
      unit_price: unitPrice.toString(),
      quantity,
    })),
  };
}

export const itemsJson = (items: SessionItem[] | null) =>
  items?.map((i) => ({ name: i.name, variant_name: i.variant_name, unit_price: formatUsdc(BigInt(i.unit_price)), quantity: i.quantity })) ?? null;
