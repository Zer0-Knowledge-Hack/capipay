import type { SnippetId } from "../../docs/snippets";

/** Text can have `code` and [links](https://...). */
export type Block =
  | string
  | { steps: string[] }
  | { list: string[] }
  | { note: string }
  | { code: SnippetId; label: string }
  | { head: string[]; rows: string[][] };
export interface DocsDict {
  title: string;
  description: string;
  intro: string;
  contents: string;
  copy: string;
  copied: string;
  groups: { title: string; sections: { id: string; title: string; blocks: Block[] }[] }[];
}

const APP = "https://capipay-app.pages.dev";
const DEMO = "https://capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa";
const REPOSITORY = "https://github.com/Zer0-Knowledge-Hack/capipay";

// Master copy. The IDs of the sections are part of the addresses: keep them the same in every language.
export const en: DocsDict = {
  title: "Documentation · CapiPay",
  description: "Charge in USDC on Stellar with CapiPay: without code, with a link, or from your own system with the API.",
  intro: "Charge in USDC on Stellar: without code, with a link, or from your own system. Everything here runs on Stellar testnet, with no real money.",
  contents: "Contents",
  copy: "Copy",
  copied: "Copied",
  groups: [
    {
      title: "Get started",
      sections: [
        {
          id: "overview",
          title: "How CapiPay works",
          blocks: [
            "Each sale opens a **checkout session**: one payment, with its amount, its own reference and a time limit. The buyer pays it from any Stellar wallet. CapiPay sees the payment on the network, marks the session `paid` and sends you the amount minus the 1% fee.",
            {
              head: ["You want to", "Use"],
              rows: [
                ["Sell several products", "A public shop with a cart, from the merchant app"],
                ["Charge one price on WhatsApp or Instagram", "A payment link"],
                ["Charge in person", "The merchant app: it shows a QR code"],
                ["Charge from your website or system", "The API"],
              ],
            },
          ],
        },
        {
          id: "sell",
          title: "Sell without code",
          blocks: [
            {
              steps: [
                `Open the [merchant app](${APP}) and sign in with Google.`,
                "In **Settings → Getting paid**, add the Stellar address where you want your money. If you have none, the app creates a test wallet for you.",
                "In **Products**, add what you sell, with its price in USDC.",
                "In **Settings → Stores**, open your shop to the public and copy its link.",
                "Share the link. Each sale appears in **Sales**, with its transactions on Stellar.",
              ],
            },
            "To charge a single price, create a link in **Charge → Payment links**. Your team can charge too: invite them in **Settings → Team**.",
          ],
        },
        {
          id: "pay",
          title: "Make a test payment",
          blocks: [
            "You need a Stellar wallet set to **testnet**. Prepare it before you open the payment, because a session expires.",
            {
              steps: [
                "Get test XLM for your account from [Friendbot](https://lab.stellar.org/account/fund).",
                "Add USDC to the wallet. The issuer is `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.",
                "Get test USDC from [Circle's faucet](https://faucet.circle.com), with Stellar testnet selected.",
                `Open the [test payment](${DEMO}) and pay it. The page changes to paid by itself.`,
              ],
            },
            { note: `No wallet? Clone the [repository](${REPOSITORY}#how-to-run) and run \`bun run demo\`: it makes a real payment on testnet with one command.` },
          ],
        },
      ],
    },
    {
      title: "Integrate the API",
      sections: [
        {
          id: "try",
          title: "Try it without a key",
          blocks: [
            "Anybody can open a payment link, so this works right now. It opens a session of 0.50 test USDC:",
            { code: "open", label: "Open a session" },
            { code: "opened", label: "Answer, shortened" },
            "Ask for its status as often as every 3 to 5 seconds:",
            { code: "follow", label: "Follow the session" },
          ],
        },
        {
          id: "keys",
          title: "Authentication",
          blocks: [
            "The rest of the API needs a key. Send it in the `Authorization` header, always from your server:",
            { code: "auth", label: "Request with a key" },
            {
              note: `Keys are not self-service yet. To get one for testnet, ask with a [question on GitHub](${REPOSITORY}/issues/new/choose). You can also [run the API on your computer](${REPOSITORY}#run-the-api-locally) and create your own. Never publish a key.`,
            },
          ],
        },
        {
          id: "sessions",
          title: "Charge from your system",
          blocks: [
            "**1. Create a session** when the buyer is ready to pay:",
            { code: "create", label: "Create a session" },
            {
              list: [
                "`amount` is a text, never a number: `\"25.00\"`. The minimum is 0.10 USDC.",
                "`session_ttl_seconds` is optional: from 300 to 86400. Without it, a session lasts 10 minutes.",
                "`Idempotency-Key` makes it safe to try again. For 24 hours, the same key with the same request returns the same session.",
                "`store_id` is optional. Without it, the sale belongs to your main store.",
              ],
            },
            "**2. Send the buyer** to the payment page of the session:",
            { code: "server", label: "Node.js" },
            "**3. Check the status** before you deliver. Trust the API, never a screenshot:",
            { code: "status", label: "Read the session" },
          ],
        },
        {
          id: "statuses",
          title: "Statuses",
          blocks: [
            {
              head: ["Status", "What happened", "What to do"],
              rows: [
                ["`created`", "The session exists and nobody has opened it", "Wait"],
                ["`pending`", "The buyer has the payment details", "Wait"],
                ["`partially_paid`", "Less than the amount arrived", "Wait: the buyer can send the rest before it expires"],
                ["`paid`", "The whole amount arrived", "Deliver"],
                ["`expired`", "The time ended", "Open another session"],
                ["`late_payment`", "Money arrived after the time ended", "Wait: if it completes the amount within 24 hours, it becomes `paid`"],
              ],
            },
            "`refunded` and `partially_refunded` are reserved: refunds are not available yet.",
          ],
        },
        {
          id: "webhooks",
          title: "Webhooks",
          blocks: [
            { note: "Webhooks are written and tested, but the testnet deployment does not send them yet. Until then, ask for the status of the session." },
            "Register a public `https` address with `POST /v1/webhook_endpoints`. The answer has the signing secret, and it is shown only once. Each status change then arrives as a signed request:",
            { code: "event", label: "Body of an event" },
            "Check the signature before you trust it. The format is [Standard Webhooks](https://www.standardwebhooks.com), so its libraries work too:",
            { code: "verify", label: "Node.js" },
            {
              list: [
                "Answer with any `2xx` within 10 seconds. Otherwise it is sent again, up to 8 times in about 45 hours.",
                "The same event can arrive twice: ignore a `webhook-id` that you already processed.",
                "Events can arrive out of order: use their `timestamp`.",
              ],
            },
          ],
        },
      ],
    },
    {
      title: "Reference",
      sections: [
        {
          id: "endpoints",
          title: "Endpoints",
          blocks: [
            "The address of the API on testnet is `https://capipay-testnet.pages.dev`. Bodies and answers are JSON.",
            {
              head: ["Endpoint", "What it does"],
              rows: [
                ["`GET /v1/account`", "Your account and its payout address"],
                ["`PUT /v1/account/payout_address`", "Where you get paid"],
                ["`POST /v1/checkout_sessions`", "Creates a session, for an amount or for products"],
                ["`GET /v1/checkout_sessions/{id}`", "One session"],
                ["`GET /v1/checkout_sessions/{id}/events`", "Its status changes"],
                ["`POST /v1/payment_links`", "Creates a payment link"],
                ["`GET /v1/payment_links`", "Your links"],
                ["`POST /v1/payment_links/{id}/deactivate`", "Turns off a link, for good"],
                ["`GET /v1/payouts`", "What was sent to you, with each transaction"],
                ["`GET` and `POST /v1/stores`", "Your stores"],
                ["`GET` and `POST /v1/products`", "Your products"],
                ["`GET` and `POST /v1/webhook_endpoints`", "Your webhook addresses"],
              ],
            },
          ],
        },
        {
          id: "errors",
          title: "Errors",
          blocks: [
            "Every error has a stable `code` for your program and a `message` for people:",
            { code: "error", label: "An error" },
            {
              head: ["HTTP", "Code", "Why"],
              rows: [
                ["400", "`invalid_request`", "The body or a parameter is not valid"],
                ["401", "`unauthorized`", "The key is missing or wrong"],
                ["404", "`not_found`", "It does not exist, or it is not yours"],
                ["410", "`link_inactive`", "The payment link was turned off"],
                ["422", "`invalid_amount`", "It is not an amount, or it is under 0.10 USDC"],
                ["422", "`payout_address_required`", "Your account has no payout address yet"],
                ["422", "`idempotency_key_reused`", "That key was used with a different request"],
                ["429", "`rate_limited`", "Too many requests: wait a minute"],
              ],
            },
          ],
        },
        {
          id: "limits",
          title: "Fees and limits",
          blocks: [
            {
              list: [
                "**Fee:** 1% of each successful payment, with no fixed part. The merchant receives the rest.",
                "**Smallest payment:** 0.10 USDC.",
                "**Overpayments:** you receive the amount of the session. The excess is held for the buyer.",
                "**Custody:** CapiPay forwards the net amount of a successful payment. It holds money only while an exception is solved.",
                "**Networks:** USDC on Stellar testnet. Mainnet is not open.",
              ],
            },
            `Something is missing or wrong? [Tell us on GitHub](${REPOSITORY}/issues/new/choose).`,
          ],
        },
      ],
    },
  ],
};
