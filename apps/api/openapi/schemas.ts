import { API_KEY_SCOPES, SESSION_STATUSES } from "@capipay/domain";
import { z } from "zod";

// The answers of the API, for its OpenAPI description. The tests check every real answer against them, and they
// are strict, so a field that is added, renamed or removed in the code fails there until it is described here.

const amount = z
  .string()
  .regex(/^\d+\.\d{2,7}$/)
  .meta({ id: "Amount", description: "An amount in USDC, as a decimal string and never as a JSON number.", examples: ["4.50"] });
const date = z.iso.datetime();
const id = (prefix: string) => z.string().meta({ examples: [`${prefix}_…`] });
const sessionStatus = z
  .enum(SESSION_STATUSES)
  .meta({ id: "SessionStatus", description: "Only `paid` means that the money of the sale is complete." });
const usdc = z.literal("USDC");
const hash = z.string().meta({ description: "The hash of the transaction on Stellar." });

export const errorResponse = z
  .strictObject({
    error: z.strictObject({
      code: z.string().meta({ description: "Stable, for your program." }),
      message: z.string().meta({ description: "For people. It can change." }),
    }),
  })
  .meta({ id: "Error" });

const listOf = <T extends z.ZodType>(item: T) => z.strictObject({ data: z.array(item) });

export const account = z
  .strictObject({
    id: id("acct"),
    name: z.string(),
    payout_address: z
      .strictObject({ address: z.string(), memo: z.strictObject({ type: z.enum(["id", "text"]), value: z.string() }).nullable() })
      .nullable()
      .meta({ description: "Where CapiPay sends the money of the sales. Null until you set it." }),
    collected_this_month: amount,
    created_at: date,
  })
  .meta({ id: "Account" });

export const store = z
  .strictObject({
    id: id("store"),
    account_id: id("acct"),
    name: z.string(),
    country: z.string().nullable().meta({ description: "ISO 3166-1 alpha-2." }),
    description: z.string(),
    is_default: z.boolean().meta({ description: "The store of a sale that names none." }),
    shop_enabled: z.boolean().meta({ description: "Whether its public shop is open." }),
    created_at: date,
  })
  .meta({ id: "Store" });
export const stores = listOf(store);

export const paymentLink = z
  .strictObject({
    id: id("plink"),
    store_id: id("store"),
    name: z.string(),
    amount,
    currency: usdc,
    session_ttl_seconds: z.int().meta({ description: "How long a buyer has to pay after opening the link." }),
    active: z.boolean(),
    created_at: date,
    deactivated_at: date.nullable(),
  })
  .meta({ id: "PaymentLink" });
export const paymentLinks = listOf(paymentLink);

const items = z
  .array(z.strictObject({ name: z.string(), variant_name: z.string(), unit_price: amount, quantity: z.int() }))
  .nullable()
  .meta({ description: "What is sold. Null for a sale of an amount alone." });

export const checkoutSession = z
  .strictObject({
    id: id("cs"),
    payment_link_id: id("plink").nullable(),
    store_id: id("store"),
    created_by: z.string().nullable().meta({ description: "The person who made the sale. Null for a link or an API key." }),
    status: sessionStatus,
    amount,
    paid_total: amount,
    overpaid_amount: amount,
    currency: usdc,
    items,
    memo: z.string().meta({ description: "The reference of the payment on Stellar." }),
    expires_at: date,
    created_at: date,
  })
  .meta({ id: "CheckoutSession" });

export const sessionEvents = listOf(
  z.strictObject({ id: z.string(), from_status: sessionStatus.nullable(), to_status: sessionStatus, created_at: date }).meta({ id: "SessionEvent" }),
);

export const publicSession = z
  .strictObject({
    id: id("cs"),
    status: sessionStatus,
    amount,
    paid_total: amount,
    currency: usdc,
    items,
    expires_at: date,
    instructions: z
      .strictObject({
        network: z.literal("testnet"),
        destination: z.string().meta({ description: "CapiPay's account. A payment to it needs the memo." }),
        muxed_destination: z.string().meta({ description: "The account and the memo in one `M…` address. A payment to it needs no memo." }),
        amount: amount.meta({ description: "What is still due." }),
        asset_code: z.string(),
        asset_issuer: z.string(),
        memo: z.string(),
        memo_type: z.literal("MEMO_ID"),
        sep7_uri: z.string().meta({ description: "Opens a wallet with the payment ready (SEP-7)." }),
      })
      .nullable()
      .meta({ description: "How to pay what is due. Null once the session cannot be paid." }),
  })
  .meta({ id: "PublicCheckoutSession" });

export const payout = z
  .strictObject({
    id: id("po"),
    session_id: id("cs"),
    network: z.string().meta({ description: "CAIP-2.", examples: ["stellar:testnet"] }),
    currency: z.string(),
    gross_amount: amount,
    fee_amount: amount,
    net_amount: amount.meta({ description: "What you receive." }),
    status: z.enum(["pending", "submitted", "confirmed"]),
    waiting: z
      .strictObject({
        reason: z.enum([
          "confirming",
          "queued",
          "retrying",
          "payout_address_missing",
          "payout_address_not_found",
          "payout_address_invalid",
          "trustline_missing",
          "trustline_not_authorized",
          "trustline_limit",
        ]),
        message: z.string(),
      })
      .nullable()
      .meta({ description: "Why you do not have the money yet. Null once it is confirmed." }),
    transaction_hash: hash.nullable(),
    created_at: date,
    confirmed_at: date.nullable(),
  })
  .meta({ id: "Payout" });
export const payouts = z.strictObject({ data: z.array(payout), has_more: z.boolean() });

const key = {
  id: id("key"),
  name: z.string(),
  scope: z.enum(API_KEY_SCOPES),
  created_at: date,
  revoked_at: date.nullable().meta({ description: "Null while the key works." }),
};
export const apiKey = z.strictObject(key).meta({ id: "ApiKey" });
export const apiKeys = listOf(apiKey);
export const newApiKey = z.strictObject({
  ...key,
  api_key: z.string().meta({ description: "The key itself. This is the only answer that has it.", examples: ["cpk_test_…"] }),
});

const endpoint = { id: id("we"), url: z.url(), created_at: date };
export const webhookEndpoints = listOf(z.strictObject(endpoint).meta({ id: "WebhookEndpoint" }));
export const newWebhookEndpoint = z.strictObject({
  ...endpoint,
  secret: z.string().meta({ description: "Checks the signatures. This is the only answer that has it." }),
});
export const deletedEndpoint = z.strictObject({ id: id("we"), deleted: z.literal(true) });
export const webhookDeliveries = listOf(
  z
    .strictObject({
      id: z.string().meta({ description: "The `webhook-id` header. The same in every attempt." }),
      type: z.string().meta({ examples: ["checkout_session.paid"] }),
      session_id: id("cs"),
      status: z.enum(["pending", "delivered", "failed"]),
      created_at: date,
      next_attempt_at: date.nullable(),
      attempts: z.array(
        z.strictObject({ attempted_at: date, response_status: z.int().nullable(), error: z.string().nullable(), duration_ms: z.int() }),
      ),
    })
    .meta({ id: "WebhookDelivery" }),
);

const storeVariant = z
  .strictObject({
    store_id: id("store"),
    variant_id: id("var"),
    price: amount.nullable().meta({ description: "Null: the price of the product." }),
    stock: z.int().nullable().meta({ description: "Null: it is not counted." }),
    available: z.boolean(),
  })
  .meta({ id: "StoreVariant" });
export { storeVariant };

export const product = z
  .strictObject({
    id: id("prod"),
    name: z.string(),
    description: z.string(),
    category: z.string().nullable(),
    discount_percent: z.int(),
    discount_ends_at: date.nullable(),
    photo_id: z.string().nullable(),
    variants: z.array(z.strictObject({ id: id("var"), name: z.string(), price: amount })),
    stores: z.array(storeVariant).meta({ description: "What each store changes." }),
  })
  .meta({ id: "Product" });
export const products = listOf(product);
export const archivedProduct = z.strictObject({ archived: z.literal(true) });
export const productPhoto = z.strictObject({ photo_id: id("photo") });

const offer = z
  .strictObject({
    id: id("prod"),
    name: z.string(),
    description: z.string(),
    category: z.string().nullable(),
    photo_id: z.string().nullable(),
    discount_percent: z.int(),
    variants: z.array(
      z.strictObject({
        id: id("var"),
        name: z.string(),
        price: amount.meta({ description: "With the discount." }),
        list_price: amount,
        max_quantity: z.int().meta({ description: "The most that one cart can have now. 0 when it is sold out." }),
      }),
    ),
  })
  .meta({ id: "Offer" });
export const offers = listOf(offer);
export const shop = z.strictObject({
  store: z.strictObject({ id: id("store"), name: z.string(), business: z.string(), country: z.string().nullable(), description: z.string() }),
  products: z.array(offer),
});

const sale = z
  .strictObject({
    id: id("cs"),
    created_at: date,
    status: sessionStatus,
    store_id: id("store"),
    store_name: z.string(),
    member_name: z.string().nullable(),
    items,
    amount,
    paid_total: amount,
    fee: amount.nullable().meta({ description: "Null until the sale is settled." }),
    net: amount.nullable().meta({ description: "Null until the sale is settled." }),
    payout_status: z.enum(["pending", "confirmed"]).nullable(),
  })
  .meta({ id: "Sale" });
export const sales = z.strictObject({
  data: z.array(sale),
  next_cursor: z.string().nullable().meta({ description: "Send it as `cursor` to get the next page. Null on the last one." }),
});
export const saleDetail = z.strictObject({
  sale,
  events: z.array(z.strictObject({ from_status: sessionStatus.nullable(), to_status: sessionStatus, at: date })),
  payments: z.array(z.strictObject({ amount, transaction_hash: hash, at: date })),
  payouts: z.array(
    z.strictObject({
      gross: amount,
      fee: amount,
      net: amount,
      status: z.enum(["pending", "submitted", "confirmed"]),
      transaction_hash: hash.nullable(),
      confirmed_at: date.nullable(),
    }),
  ),
});

const period = z.strictObject({ from: z.iso.date(), to: z.iso.date() });
const totals = z.strictObject({ collected: amount, fees: amount, net: amount, sales: z.int(), average: amount }).meta({ id: "Totals" });
const groups = z.array(
  z.strictObject({ id: z.string().nullable(), name: z.string().nullable(), collected: amount, sales: z.int() }).meta({ id: "SalesGroup" }),
);
export const report = z.strictObject({
  period,
  previous_period: period,
  totals,
  previous_totals: totals,
  by_day: z.array(z.strictObject({ date: z.iso.date(), collected: amount, sales: z.int() })),
  by_business: groups,
  by_store: groups,
  by_country: groups,
  by_member: groups,
  top_products: z.array(z.strictObject({ id: z.string(), name: z.string(), quantity: z.int(), collected: amount })),
});

const brandName = z.strictObject({ name: z.string() });
export const brand = z.strictObject({
  brand: brandName.nullable(),
  franchises: z.array(z.strictObject({ id: id("acct"), name: z.string(), since: date })),
});
export const brandInvitation = z.strictObject({ token: z.string(), expires_at: date });
export const invitingBrand = z.strictObject({ brand: brandName });
export const leftBrand = z.strictObject({ left: z.literal(true) });
export const removedFranchise = z.strictObject({ removed: z.literal(true) });
