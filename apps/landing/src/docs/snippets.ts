// The same in every language. The API answers these requests on testnet.
export const API = "https://capipay-testnet.pages.dev";
export const DEMO_LINK_ID = "plink_wastndwklmg3dohbnddees7hwa";

export const SNIPPETS = {
  open: `curl -X POST ${API}/v1/public/payment_links/${DEMO_LINK_ID}/sessions`,
  opened: `{
  "id": "cs_...",
  "status": "pending",
  "amount": "0.50",
  "paid_total": "0.00",
  "currency": "USDC",
  "expires_at": "2026-12-30T03:32:03.728Z",
  "instructions": {
    "network": "testnet",
    "muxed_destination": "MDB2...",
    "amount": "0.50",
    "asset_code": "USDC",
    "sep7_uri": "web+stellar:pay?destination=..."
  }
}`,
  follow: `curl ${API}/v1/public/checkout_sessions/cs_...`,
  auth: `curl ${API}/v1/account \\
  -H "Authorization: Bearer $CAPIPAY_API_KEY"`,
  create: `curl -X POST ${API}/v1/checkout_sessions \\
  -H "Authorization: Bearer $CAPIPAY_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1042" \\
  -d '{"amount": "25.00"}'`,
  server: `// On your server: the key must never reach the browser.
const res = await fetch("${API}/v1/checkout_sessions", {
  method: "POST",
  headers: {
    "Authorization": \`Bearer \${process.env.CAPIPAY_API_KEY}\`,
    "Content-Type": "application/json",
    "Idempotency-Key": order.id,
  },
  body: JSON.stringify({ amount: "25.00" }),
});
if (!res.ok) throw new Error((await res.json()).error.code);

const session = await res.json();
// Keep session.id with the order, then send the buyer here:
const url = \`https://capipay-checkout.pages.dev/session/\${session.id}\`;`,
  status: `curl ${API}/v1/checkout_sessions/cs_... \\
  -H "Authorization: Bearer $CAPIPAY_API_KEY"`,
  event: `{
  "type": "checkout_session.paid",
  "timestamp": "2026-12-30T03:32:03.728Z",
  "data": {
    "id": "cs_...",
    "status": "paid",
    "previous_status": "pending",
    "amount": "25.00",
    "paid_total": "25.00",
    "overpaid_amount": "0.00",
    "currency": "USDC",
    "store_id": "store_...",
    "payment_link_id": null
  }
}`,
  verify: `import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody is the text of the request, before JSON.parse.
export function isFromCapiPay(headers, rawBody, secret) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300)) return false;

  const key = Buffer.from(secret.replace("whsec_", ""), "base64");
  const expected = createHmac("sha256", key)
    .update(\`\${id}.\${timestamp}.\${rawBody}\`)
    .digest();
  const received = Buffer.from((headers["webhook-signature"] ?? "").replace("v1,", ""), "base64");
  return received.length === expected.length && timingSafeEqual(received, expected);
}`,
  error: `{
  "error": {
    "code": "invalid_amount",
    "message": "Payment amounts start at 0.10 USDC"
  }
}`,
} as const;
export type SnippetId = keyof typeof SNIPPETS;
