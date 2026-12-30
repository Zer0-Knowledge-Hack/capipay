// Master copy. es.ts and pt-BR.ts must match this shape (enforced by the Dict type).
export const en = {
  meta: {
    title: "CapiPay · USDC payments verified on Stellar",
    description:
      "Payment links and an API in USDC on Stellar for Latin American merchants. Verified on-chain, straight to your wallet.",
  },
  header: {
    skip: "Skip to content",
    nav: { how: "How it works", pricing: "Pricing", developers: "Developers", docs: "Docs" },
    navLabel: "Main",
    languageLabel: "Language",
    cta: "Try it on testnet",
  },
  hero: {
    eyebrow: "USDC payment links and API · Stellar",
    badge: "Live on testnet · no real money",
    title: "Get paid in USDC. Your business keeps going.",
    sub: "Share a link on WhatsApp or Instagram. The payment is verified on the network, not in a screenshot, and the net amount is sent to your wallet automatically.",
    primary: "Try it on testnet",
    secondary: "See the API",
    previewLabel: "Checkout preview",
    merchant: "Example · Soy candles",
    timer: "Time left to pay",
    pay: "Pay with wallet",
    paid: "Paid",
    paidSub: "Already in your wallet",
  },
  why: {
    eyebrow: "No more fake receipts",
    title: "A screenshot isn't proof. The payment status is.",
    features: [
      {
        title: "Verified on-chain",
        text: "CapiPay detects the payment on Stellar and matches it to the session's memo. Nobody can show you a payment that doesn't exist.",
      },
      {
        title: "Your business keeps going",
        text: "When the payment is confirmed, its status changes by itself. A signed webhook tells your own system, so it continues too.",
      },
      {
        title: "Straight to your wallet",
        text: "The net amount is forwarded automatically to your payout wallet. We hold money only while a problem with a payment is solved.",
      },
    ],
  },
  how: {
    eyebrow: "How it works",
    title: "From link to wallet, in three steps.",
    steps: [
      {
        title: "Create your link",
        text: "Set the amount in USDC and connect your payout wallet. Sign-up is not open yet.",
      },
      {
        title: "Share it",
        text: "Send it on WhatsApp, Instagram or your website. Each time someone opens it, a session with its own memo is created.",
      },
      {
        title: "Get paid and keep going",
        text: "The payment is verified on Stellar and the net amount is sent to your wallet. You get on with your day.",
      },
    ],
  },
  states: {
    eyebrow: "Every payment, with its status",
    title: "Know what happened without reading the blockchain",
    text: "Partial, extra or late payments follow clear rules. If money is missing, the buyer tops up with the same memo before the session expires.",
    caption: "Example payments",
    columns: { item: "Item", amount: "Amount", status: "Status" },
    items: ["Soy candles", "3-scent pack", "Bamboo diffuser", "Gift card"],
    status: { paid: "Paid", waiting: "Waiting", partial: "Partial", expired: "Expired" },
  },
  developers: {
    eyebrow: "For developers",
    title: "One API. The same engine the links use.",
    text: "Create checkout sessions from your SaaS and ask for their status. The payment links run on this same public API. Signed webhooks tell you when each status changes.",
    codeLabel: "Illustrative example",
    cta: "Read the documentation",
  },
  pricing: {
    eyebrow: "Pricing",
    title: "1% per successful payment. No fixed fee.",
    sub: "No setup fee, no monthly fee, no surcharge for instant payouts. Lower fees for higher volume are planned.",
    tiers: [
      { fee: "1%", range: "Up to 10,000 USDC/month" },
      { fee: "0.8%", range: "10,000–50,000 USDC/month" },
      { fee: "0.6%", range: "Over 50,000 USDC/month" },
    ],
    note: "Today every payment has the 1% fee. The other tiers are not active yet.",
  },
  testnet: {
    title: "See it work on testnet.",
    sub: "Pay a test link, fill a cart in the demo shop or open your own store. Everything runs on Stellar testnet, with test money.",
    pay: "Pay a test link",
    shop: "Visit the demo shop",
    app: "Open the merchant app",
    cta: "For developers: run a payment with one command",
  },
  footer: {
    tagline: "USDC payments verified on Stellar · Made in Latin America",
    source: "Source code",
    copyright: "© 2026 CapiPay",
  },
};

export type Dict = typeof en;
