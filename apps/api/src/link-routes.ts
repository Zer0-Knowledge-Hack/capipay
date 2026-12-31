import { formatUsdc, MAX_SESSION_TTL_SECONDS, MIN_SESSION_TTL_SECONDS, parsePaymentAmount, validateSessionTtl } from "@capipay/domain";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, canSeeStore, chooseStore, readJson, storeScope, type AppEnv } from "./app";
import { newId } from "./auth";
import { STELLAR_TESTNET } from "./networks";
import type { PaymentLink, PaymentLinkRepository } from "./link-repository";
import type { Repository } from "./repository";

export interface LinkRouteDeps {
  /** An API key, the owner, or a manager for their stores. */
  manager: MiddlewareHandler<AppEnv>;
  accounts: Repository;
  links: PaymentLinkRepository;
}

/** `validateSessionTtl` checks these limits: this only describes them. */
export const sessionTtlLimits = { type: "integer", minimum: MIN_SESSION_TTL_SECONDS, maximum: MAX_SESSION_TTL_SECONDS } as const;

export const createLinkBody = z.object({
  name: z.string().trim().min(1).max(100),
  // A decimal string, never a JSON number, so no amount passes through a float.
  amount: z.string(),
  store_id: z.string().nullable().optional(),
  session_ttl_seconds: z
    .number()
    .optional()
    .meta({ ...sessionTtlLimits, description: "How long a buyer has to pay: from 300 to 86400 seconds." }),
});

export const paymentLinkJson = (link: PaymentLink) => ({
  id: link.id,
  store_id: link.storeId,
  name: link.name,
  amount: formatUsdc(link.amount),
  currency: "USDC",
  session_ttl_seconds: link.sessionTtlSeconds,
  active: link.active,
  created_at: link.createdAt.toISOString(),
  deactivated_at: link.deactivatedAt?.toISOString() ?? null,
});

const notFound = () => new ApiError(404, "not_found", "Payment link not found");

/** Throws unless the account can take payments: money needs somewhere to go. */
export async function assertCanReceive(accounts: Repository, accountId: string): Promise<void> {
  const account = await accounts.getAccount(accountId);
  if (!account?.payoutDestinations[STELLAR_TESTNET]) {
    throw new ApiError(422, "payout_address_required", "Set a payout address before taking payments");
  }
}

export function mountLinkRoutes(app: Hono<AppEnv>, { manager, accounts, links }: LinkRouteDeps): void {
  app.post("/v1/payment_links", manager, async (c) => {
    const accountId = c.get("accountId");
    const body = await readJson(c, createLinkBody);
    const amount = parsePaymentAmount(body.amount);
    const sessionTtlSeconds = validateSessionTtl(body.session_ttl_seconds);
    const storeId = await chooseStore(c, body.store_id ?? null, (id) => links.storeBelongsTo(accountId, id));
    await assertCanReceive(accounts, accountId);
    const link = await links.createPaymentLink({ id: newId("plink"), accountId, storeId, name: body.name, amount, sessionTtlSeconds });
    return c.json(paymentLinkJson(link), 201);
  });

  app.get("/v1/payment_links", manager, async (c) => {
    const all = await links.listPaymentLinks(c.get("accountId"));
    return c.json({ data: all.filter((link) => canSeeStore(c, link.storeId)).map(paymentLinkJson) });
  });

  app.get("/v1/payment_links/:id", manager, async (c) => {
    const link = await links.getPaymentLink(c.get("accountId"), c.req.param("id"));
    if (!link || !canSeeStore(c, link.storeId)) throw notFound();
    return c.json(paymentLinkJson(link));
  });

  app.post("/v1/payment_links/:id/deactivate", manager, async (c) => {
    const id = c.req.param("id");
    const accountId = c.get("accountId");
    if (storeScope(c) !== null) {
      const current = await links.getPaymentLink(accountId, id);
      if (!current || !canSeeStore(c, current.storeId)) throw notFound();
    }
    const link = await links.deactivatePaymentLink(accountId, id);
    if (!link) throw notFound();
    return c.json(paymentLinkJson(link));
  });
}
