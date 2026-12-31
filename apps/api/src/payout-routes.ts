import { formatUsdc } from "@capipay/domain";
import type { Hono, MiddlewareHandler } from "hono";
import { ApiError, type AppEnv } from "./app";
import { ACCEPTED_TOKENS } from "./networks";
import type { MerchantPayout, PayoutListRepository } from "./payout-list-repository";

export type { MerchantPayout };

export interface PayoutRouteDeps {
  merchant: MiddlewareHandler<AppEnv>;
  payouts: PayoutListRepository;
}

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;
const PAYOUT_ID = /^po_[a-z2-7]+$/;

const AGAIN = "The payout is tried again automatically, usually within an hour.";

/**
 * What the merchant can fix, by the error the payout engine stored. They describe the last attempt, because the
 * merchant may have fixed it since. Any other error is CapiPay's own and is never shown.
 */
const FIXABLE: readonly { error: RegExp; reason: string; message: string }[] = [
  {
    error: /^The payout destination does not exist on the network$/,
    reason: "payout_address_not_found",
    message: `The payout address did not exist on the network at the last attempt. Create the account or set another address. ${AGAIN}`,
  },
  {
    error: /^The payout destination (is CapiPay's own account|address is rejected by Horizon)$/,
    reason: "payout_address_invalid",
    message: `The payout address could not be used at the last attempt. Set another address. ${AGAIN}`,
  },
  {
    error: /^The payout destination has no trustline to /,
    reason: "trustline_missing",
    message: `The payout address had no trustline to this asset at the last attempt. Add it in your wallet. ${AGAIN}`,
  },
  {
    error: /^The payout destination is not authorized to hold /,
    reason: "trustline_not_authorized",
    message: `The payout address was not authorized to hold this asset at the last attempt. Set another address. ${AGAIN}`,
  },
  {
    error: /^The payout destination's \S+ trustline limit is too low /,
    reason: "trustline_limit",
    message: `The trustline limit of the payout address was too low at the last attempt. Raise it in your wallet. ${AGAIN}`,
  },
];

/** Why the merchant does not have the money yet. Null once it does. */
function waitingFor({ status, hasDestination, lastError }: MerchantPayout): { reason: string; message: string } | null {
  if (status === "confirmed") return null;
  if (status === "submitted") return { reason: "confirming", message: "The payout was sent and waits for the network to confirm it." };
  if (!hasDestination) {
    return { reason: "payout_address_missing", message: `There is no payout address on this network. Set one. ${AGAIN}` };
  }
  if (lastError === null) return { reason: "queued", message: "The payout waits for its turn to be sent." };
  const known = FIXABLE.find(({ error }) => error.test(lastError));
  return known ? { reason: known.reason, message: known.message } : { reason: "retrying", message: `The payout could not be sent yet. ${AGAIN}` };
}

export const payoutJson = (payout: MerchantPayout) => ({
  id: payout.id,
  session_id: payout.sessionId,
  network: payout.network,
  currency: ACCEPTED_TOKENS.find((t) => t.network === payout.network && t.asset === payout.asset)?.symbol ?? payout.asset,
  gross_amount: formatUsdc(payout.gross),
  fee_amount: formatUsdc(payout.fee),
  net_amount: formatUsdc(payout.net),
  status: payout.status,
  waiting: waitingFor(payout),
  transaction_hash: payout.transactionHash,
  created_at: payout.createdAt.toISOString(),
  confirmed_at: payout.confirmedAt?.toISOString() ?? null,
});

function parseLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  const limit = /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > MAX_LIMIT) throw new ApiError(400, "invalid_request", `limit must be a whole number from 1 to ${MAX_LIMIT}`);
  return limit;
}

export function mountPayoutRoutes(app: Hono<AppEnv>, { merchant, payouts }: PayoutRouteDeps): void {
  app.get("/v1/payouts", merchant, async (c) => {
    const limit = parseLimit(c.req.query("limit"));
    const after = c.req.query("starting_after") ?? null;
    // One more than asked for tells whether another page follows.
    const found = after === null || PAYOUT_ID.test(after) ? await payouts.listPayouts(c.get("accountId"), { limit: limit + 1, after }) : null;
    if (!found) throw new ApiError(400, "invalid_request", "starting_after must be the ID of one of your payouts");
    return c.json({ data: found.slice(0, limit).map(payoutJson), has_more: found.length > limit });
  });

  app.get("/v1/payouts/:id", merchant, async (c) => {
    const id = c.req.param("id");
    const payout = PAYOUT_ID.test(id) ? await payouts.getPayout(c.get("accountId"), id) : null;
    if (!payout) throw new ApiError(404, "not_found", "Payout not found");
    return c.json(payoutJson(payout));
  });
}
