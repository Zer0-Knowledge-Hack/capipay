import { z } from "zod";
import { createEndpointBody } from "../src/webhook-routes";
import { createKeyBody } from "../src/api-key-routes";
import { createLinkBody } from "../src/link-routes";
import { createSessionBody } from "../src/session-routes";
import { createStoreBody, payoutBody, updateStoreBody } from "../src/routes";
import { DEFAULT_LIMIT, MAX_LIMIT } from "../src/payout-routes";
import { productBody, settingsBody, shopSessionBody } from "../src/catalog-routes";
import { brandTokenBody, exportQuery, reportQuery, salesQuery } from "../src/report-routes";
import * as schemas from "./schemas";

/** The limits of `wrangler.jsonc`, by the name of their binding. A test checks that both say the same. */
export const RATE_LIMITS = {
  API_KEY_LIMITER: { limit: 30, per: "IP address, together with every other request that uses an API key" },
  OPEN_IP_LIMITER: { limit: 30, per: "IP address" },
  OPEN_LINK_LIMITER: { limit: 10, per: "IP address and link or shop" },
  LINK_SESSION_LIMITER: { limit: 120, per: "link or shop, for all its buyers" },
  CHECKOUT_LIMITER: { limit: 60, per: "IP address" },
  PHOTO_LIMITER: { limit: 300, per: "IP address" },
} as const;
export type RateLimitName = keyof typeof RATE_LIMITS;

export interface Operation {
  method: "get" | "post" | "put" | "patch" | "delete";
  /** As Hono writes it: `/v1/stores/:id`. */
  path: string;
  tag: string;
  summary: string;
  description?: string;
  /** Public operations need no credentials. */
  access: "api_key" | "public";
  limits: readonly RateLimitName[];
  query?: z.ZodObject;
  body?: z.ZodType | "photo";
  /** Takes the optional `Idempotency-Key` header. */
  idempotent?: true;
  status: 200 | 201;
  response: z.ZodType | "csv" | "photo";
  /** The codes of its errors by status. 401, 429 and 500 are added to the ones that can have them. */
  errors?: Partial<Record<400 | 403 | 404 | 409 | 410 | 413 | 422, readonly string[]>>;
}

type Details = Omit<Operation, "method" | "path" | "tag" | "access" | "limits" | "status"> & { status?: 201 };

const withKey = (tag: string, method: Operation["method"], path: string, details: Details): Operation => ({
  status: 200,
  ...details,
  method,
  path,
  tag,
  access: "api_key",
  limits: ["API_KEY_LIMITER"],
});
const open = (tag: string, method: Operation["method"], path: string, limits: readonly RateLimitName[], details: Details): Operation => ({
  status: 200,
  ...details,
  method,
  path,
  tag,
  access: "public",
  limits,
});

const NOT_FOUND = ["not_found"] as const;
const INVALID = ["invalid_request"] as const;
/** The operation needs a key with the `owner` scope. */
const OWNER = ["insufficient_scope"] as const;
const OPENING = ["OPEN_IP_LIMITER", "OPEN_LINK_LIMITER", "LINK_SESSION_LIMITER"] as const;
const payoutsQuery = z.object({
  limit: z.int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  starting_after: z.string().optional().meta({ description: "The ID of the last payout of the page before." }),
});

export const OPERATIONS: readonly Operation[] = [
  withKey("Account", "get", "/v1/account", { summary: "Get your account", response: schemas.account }),
  withKey("Account", "put", "/v1/account/payout_address", {
    summary: "Set where you receive the money",
    description: "A Stellar account with a trustline to USDC. Send a memo if the account is shared, as in an exchange.",
    body: payoutBody,
    response: schemas.account,
    errors: { 400: INVALID, 403: OWNER, 422: ["invalid_address", "invalid_memo"] },
  }),

  withKey("API keys", "post", "/v1/api_keys", {
    summary: "Create an API key",
    description:
      "An `owner` key can do everything. A `payments` key is for your server: it takes payments, manages stores, products and the brand, and reads sales and payouts. It cannot change the payout address, the API keys or the webhook endpoints. Up to 10 active keys.",
    body: createKeyBody,
    status: 201,
    response: schemas.newApiKey,
    errors: { 400: INVALID, 403: OWNER, 422: ["api_key_limit"] },
  }),
  withKey("API keys", "get", "/v1/api_keys", {
    summary: "List your API keys",
    description: "The oldest first, with the revoked ones. Never the keys themselves.",
    response: schemas.apiKeys,
    errors: { 403: OWNER },
  }),
  withKey("API keys", "post", "/v1/api_keys/:id/revoke", {
    summary: "Revoke an API key",
    description: "It stops working at once. The last active `owner` key cannot be revoked: create another one first.",
    response: schemas.apiKey,
    errors: { 403: OWNER, 404: NOT_FOUND, 422: ["last_owner_key"] },
  }),

  withKey("Stores", "post", "/v1/stores", {
    summary: "Create a store",
    body: createStoreBody,
    status: 201,
    response: schemas.store,
    errors: { 400: INVALID, 422: ["invalid_country"] },
  }),
  withKey("Stores", "get", "/v1/stores", { summary: "List your stores", response: schemas.stores }),
  withKey("Stores", "patch", "/v1/stores/:id", {
    summary: "Change a store",
    description: "Changes only what you send. Opening its shop needs a payout address.",
    body: updateStoreBody,
    response: schemas.store,
    errors: { 400: INVALID, 404: NOT_FOUND, 422: ["invalid_country", "payout_address_required"] },
  }),

  withKey("Payment links", "post", "/v1/payment_links", {
    summary: "Create a payment link",
    description:
      "The buyer opens it at `/pay/{id}` on the hosted payment page. The amount is 0.10 USDC or more. Without `store_id` it belongs to the default store.",
    body: createLinkBody,
    status: 201,
    response: schemas.paymentLink,
    errors: { 400: INVALID, 422: ["invalid_amount", "invalid_session_ttl", "invalid_store", "payout_address_required"] },
  }),
  withKey("Payment links", "get", "/v1/payment_links", { summary: "List your payment links", response: schemas.paymentLinks }),
  withKey("Payment links", "get", "/v1/payment_links/:id", {
    summary: "Get a payment link",
    response: schemas.paymentLink,
    errors: { 404: NOT_FOUND },
  }),
  withKey("Payment links", "post", "/v1/payment_links/:id/deactivate", {
    summary: "Turn off a payment link",
    description: "Nobody can open it again. Sessions that are already open can still be paid.",
    response: schemas.paymentLink,
    errors: { 404: NOT_FOUND },
  }),

  withKey("Checkout sessions", "post", "/v1/checkout_sessions", {
    summary: "Create a checkout session",
    description: "One sale to pay. Send either `amount` or `items`, never both. CapiPay calculates the total of the items.",
    body: createSessionBody,
    idempotent: true,
    status: 201,
    response: schemas.checkoutSession,
    errors: {
      400: INVALID,
      422: [
        "invalid_amount",
        "invalid_cart",
        "invalid_session_ttl",
        "invalid_store",
        "item_unavailable",
        "out_of_stock",
        "payout_address_required",
        "idempotency_key_reused",
      ],
    },
  }),
  withKey("Checkout sessions", "get", "/v1/checkout_sessions/:id", {
    summary: "Get a checkout session",
    response: schemas.checkoutSession,
    errors: { 404: NOT_FOUND },
  }),
  withKey("Checkout sessions", "get", "/v1/checkout_sessions/:id/events", {
    summary: "List the status changes of a session",
    response: schemas.sessionEvents,
    errors: { 404: NOT_FOUND },
  }),

  withKey("Payouts", "get", "/v1/payouts", {
    summary: "List your payouts",
    description: "The newest first.",
    query: payoutsQuery,
    response: schemas.payouts,
    errors: { 400: INVALID },
  }),
  withKey("Payouts", "get", "/v1/payouts/:id", { summary: "Get a payout", response: schemas.payout, errors: { 404: NOT_FOUND } }),

  withKey("Webhooks", "post", "/v1/webhook_endpoints", {
    summary: "Register a webhook endpoint",
    description: "A public `https` address. Each status change of a session is sent to it, signed as in Standard Webhooks.",
    body: createEndpointBody,
    status: 201,
    response: schemas.newWebhookEndpoint,
    errors: { 400: INVALID, 403: OWNER, 422: ["invalid_webhook_url", "webhook_endpoint_limit"] },
  }),
  withKey("Webhooks", "get", "/v1/webhook_endpoints", {
    summary: "List your webhook endpoints",
    response: schemas.webhookEndpoints,
    errors: { 403: OWNER },
  }),
  withKey("Webhooks", "get", "/v1/webhook_endpoints/:id/deliveries", {
    summary: "List the deliveries of an endpoint, with their attempts",
    response: schemas.webhookDeliveries,
    errors: { 403: OWNER, 404: NOT_FOUND },
  }),
  withKey("Webhooks", "delete", "/v1/webhook_endpoints/:id", {
    summary: "Remove a webhook endpoint",
    response: schemas.deletedEndpoint,
    errors: { 403: OWNER, 404: NOT_FOUND },
  }),

  withKey("Products", "get", "/v1/products", { summary: "List your products", response: schemas.products }),
  withKey("Products", "post", "/v1/products", {
    summary: "Create a product",
    description: "With the same `Idempotency-Key`, the product of the first request is changed and no second one is made.",
    body: productBody,
    idempotent: true,
    status: 201,
    response: schemas.product,
    errors: { 400: INVALID, 422: ["invalid_amount", "invalid_discount", "invalid_variant", "too_many_products"] },
  }),
  withKey("Products", "put", "/v1/products/:id", {
    summary: "Replace a product",
    description: "A variant without `id` is new. One that is not sent is removed.",
    body: productBody,
    response: schemas.product,
    errors: { 400: INVALID, 404: NOT_FOUND, 422: ["invalid_amount", "invalid_discount", "invalid_variant"] },
  }),
  withKey("Products", "post", "/v1/products/:id/archive", {
    summary: "Stop selling a product",
    response: schemas.archivedProduct,
    errors: { 404: NOT_FOUND },
  }),
  withKey("Products", "put", "/v1/products/:id/photo", {
    summary: "Set the photo of a product",
    description: "The bytes of a JPEG, PNG or WebP image, up to 400 KB.",
    body: "photo",
    response: schemas.productPhoto,
    errors: { 404: NOT_FOUND, 413: ["payload_too_large"], 422: ["invalid_photo"] },
  }),
  withKey("Products", "get", "/v1/stores/:id/offers", {
    summary: "List what a store sells now",
    response: schemas.offers,
    errors: { 404: NOT_FOUND },
  }),
  withKey("Products", "patch", "/v1/stores/:store/variants/:variant", {
    summary: "Change the price, stock or availability of a variant in a store",
    description: "Changes only what you send. With `expected_stock`, the stock changes only if it is still that number.",
    body: settingsBody,
    response: schemas.storeVariant,
    errors: { 400: INVALID, 404: NOT_FOUND, 409: ["stock_changed"], 422: ["invalid_amount"] },
  }),

  withKey("Sales and reports", "get", "/v1/reports", {
    summary: "Get the totals of a period",
    description:
      "Up to 366 days, compared with the same number of days before. With `scope=brand` it adds your franchises, without people or products.",
    query: reportQuery,
    response: schemas.report,
    errors: { 400: INVALID },
  }),
  withKey("Sales and reports", "get", "/v1/sales", {
    summary: "List your sales",
    description: "The newest first.",
    query: salesQuery,
    response: schemas.sales,
    errors: { 400: INVALID },
  }),
  withKey("Sales and reports", "get", "/v1/sales/export", {
    summary: "Download your sales as a CSV file",
    query: exportQuery,
    response: "csv",
    errors: { 400: INVALID, 422: ["export_too_large"] },
  }),
  withKey("Sales and reports", "get", "/v1/sales/:id", {
    summary: "Get a sale with its payments and payouts",
    response: schemas.saleDetail,
    errors: { 404: NOT_FOUND },
  }),

  withKey("Brands", "get", "/v1/brand", { summary: "Get your brand and your franchises", response: schemas.brand }),
  withKey("Brands", "post", "/v1/brand/invitations", { summary: "Invite a business to your brand", status: 201, response: schemas.brandInvitation }),
  withKey("Brands", "post", "/v1/brand/invitation", {
    summary: "See who sent an invitation",
    body: brandTokenBody,
    response: schemas.invitingBrand,
    errors: { 400: INVALID, 404: NOT_FOUND },
  }),
  withKey("Brands", "post", "/v1/brand/join", {
    summary: "Join a brand",
    description: "The brand sees your totals, never your products or your people.",
    body: brandTokenBody,
    response: schemas.invitingBrand,
    errors: { 400: INVALID, 404: NOT_FOUND, 409: ["already_in_brand"], 422: ["invalid_brand"] },
  }),
  withKey("Brands", "post", "/v1/brand/leave", { summary: "Leave your brand", response: schemas.leftBrand, errors: { 404: NOT_FOUND } }),
  withKey("Brands", "delete", "/v1/brand/franchises/:id", {
    summary: "Remove a franchise from your brand",
    response: schemas.removedFranchise,
    errors: { 404: NOT_FOUND },
  }),

  open("Public", "post", "/v1/public/payment_links/:id/sessions", OPENING, {
    summary: "Open a payment link",
    description: "Creates the session that the buyer pays, with its instructions.",
    status: 201,
    response: schemas.publicSession,
    errors: { 404: NOT_FOUND, 410: ["link_inactive"] },
  }),
  open("Public", "get", "/v1/public/checkout_sessions/:id", ["CHECKOUT_LIMITER"], {
    summary: "Get the status of a session and how to pay it",
    description: "To follow a payment, ask every 3 to 5 seconds.",
    response: schemas.publicSession,
    errors: { 404: NOT_FOUND },
  }),
  open("Public", "get", "/v1/public/shops/:id", ["CHECKOUT_LIMITER"], {
    summary: "Get the public shop of a store",
    description: "Its requests are counted apart from the ones of checkout sessions.",
    response: schemas.shop,
    errors: { 404: NOT_FOUND },
  }),
  open("Public", "post", "/v1/public/shops/:id/sessions", OPENING, {
    summary: "Buy a cart from a shop",
    description: "Send `expected_total`, the total that the buyer saw, to be told if a price changed.",
    body: shopSessionBody,
    idempotent: true,
    status: 201,
    response: schemas.publicSession,
    errors: {
      400: INVALID,
      404: NOT_FOUND,
      409: ["price_changed"],
      422: ["invalid_amount", "invalid_cart", "item_unavailable", "out_of_stock", "idempotency_key_reused"],
    },
  }),
  open("Public", "get", "/v1/public/product_photos/:id", ["PHOTO_LIMITER"], {
    summary: "Get the photo of a product",
    response: "photo",
    errors: { 404: NOT_FOUND },
  }),
];

/** Routes that the document leaves out, with the reason. A route has to be here or in `OPERATIONS`. */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  "GET /health": "Not part of the API: it says whether the Worker answers",
  "GET /v1/openapi.json": "The document itself",
  "POST /v1/accounts": "Administrator",
  "POST /v1/watcher/cursor": "Administrator",
  "POST /v1/auth/google/start": "Merchant app",
  "POST /v1/auth/google": "Merchant app",
  "GET /v1/auth/me": "Merchant app",
  "POST /v1/auth/sign_out": "Merchant app",
  "POST /v1/auth/device/forget": "Merchant app",
  "POST /v1/auth/invitation": "Merchant app",
  "POST /v1/auth/invitation/accept": "Merchant app",
  "GET /v1/auth/device": "Merchant app",
  "POST /v1/auth/unlock": "Merchant app",
  "PUT /v1/auth/pin": "Merchant app",
  "GET /v1/members": "Merchant app",
  "POST /v1/members/invitations": "Merchant app",
  "DELETE /v1/members/invitations/:id": "Merchant app",
  "POST /v1/members/:id/remove": "Merchant app",
  "POST /v1/members/:id/reset_access": "Merchant app",
};
