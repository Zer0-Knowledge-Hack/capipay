# CapiPay landing

The marketing landing page for CapiPay, a USDC payment gateway on Stellar for Latin American merchants, and its public documentation at `/docs`.

> **A page about the product, not the product.** It has no accounts, payments or backend, and it collects no data. The payment cards and the payment list are examples, and the API example is illustrative. To see real testnet payments, follow [How to run](../../README.md#how-to-run).

## Run

Requires [Bun](https://bun.sh).

```sh
bun install
bun run dev        # local dev server
bun run typecheck  # TypeScript, no emit
bun run build      # typecheck + production build into dist/
bun run preview    # serve the production build
```

## Where things live

| Path | What |
|---|---|
| `src/i18n/en.ts` | Master copy (English). Its shape is the `Dict` type |
| `src/i18n/es.ts`, `src/i18n/pt-BR.ts` | Spanish and Brazilian Portuguese. A missing key is a type error |
| `src/i18n/index.tsx` | Language context. Initial language: `?lang=`, then the saved choice, then the browser, then English |
| `src/docs/` | The documentation page and its code samples, the same in every language |
| `src/i18n/docs/` | Text of the documentation. Keep the section IDs the same in the three languages |
| `src/components/` | Header, page sections and lake ornaments |
| `src/styles/tokens.css` | Brand tokens, copied from `docs/brand/tokens.css` |
| `public/` | Logo files, copied from `docs/brand/logo/` |

## Language rules

English is the master copy. Spanish is neutral Latin American with *tú* (no voseo, no regional slang). Portuguese is Brazilian with *você*. See the voice section of [`docs/brand/README.md`](../../docs/brand/README.md#6-voice).
