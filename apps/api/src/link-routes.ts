import { formatUsdc, parsePaymentAmount, validateSessionTtl } from "@capipay/domain";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, readJson, type AppEnv } from "./app";
import { newId } from "./auth";
import { STELLAR_TESTNET } from "./networks";
import type { PaymentLink, PaymentLinkRepository } from "./link-repository";
import type { Repository } from "./repository";

export interface LinkRouteDeps {
  merchant: MiddlewareHandler<AppEnv>;
  accounts: Repository;
  links: PaymentLinkRepository;
}

const createBody = z.object({
  name: z.string().trim().min(1).max(100),
  // A decimal string, never a JSON number, so no amount passes through a float.
  amount: z.string(),
  store_id: z.string().nullable().optional(),
  session_ttl_seconds: z.number().optional(),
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

export function mountLinkRoutes(app: Hono<AppEnv>, { merchant, accounts, links }: LinkRouteDeps): void {
  app.post("/v1/payment_links", merchant, async (c) => {
    const accountId = c.get("accountId");
    const body = await readJson(c, createBody);
    const amount = parsePaymentAmount(body.amount);
    const sessionTtlSeconds = validateSessionTtl(body.session_ttl_seconds);
    const storeId = body.store_id ?? null;
    if (storeId !== null && !(await links.storeBelongsTo(accountId, storeId))) {
      throw new ApiError(422, "invalid_store", "The store does not exist on this account");
    }
    await assertCanReceive(accounts, accountId);
    const link = await links.createPaymentLink({ id: newId("plink"), accountId, storeId, name: body.name, amount, sessionTtlSeconds });
    return c.json(paymentLinkJson(link), 201);
  });

  app.get("/v1/payment_links", merchant, async (c) =>
    c.json({ data: (await links.listPaymentLinks(c.get("accountId"))).map(paymentLinkJson) }),
  );

  app.get("/v1/payment_links/:id", merchant, async (c) => {
    const link = await links.getPaymentLink(c.get("accountId"), c.req.param("id"));
    if (!link) throw notFound();
    return c.json(paymentLinkJson(link));
  });

  app.post("/v1/payment_links/:id/deactivate", merchant, async (c) => {
    const link = await links.deactivatePaymentLink(c.get("accountId"), c.req.param("id"));
    if (!link) throw notFound();
    return c.json(paymentLinkJson(link));
  });
}
