import { formatUsdc, parseCountry, parsePayoutDestination } from "@capipay/domain";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, canSeeStore, readJson, requireAdmin, requireOwnerAccess, type AppEnv } from "./app";
import { generateApiKey, hashApiKey, newId } from "./auth";
import { STELLAR_TESTNET } from "./networks";
import { assertCanReceive } from "./link-routes";
import type { Account, Repository, Store } from "./repository";

export interface RouteDeps {
  /** Checks the API key and sets the account. */
  merchant: MiddlewareHandler<AppEnv>;
  /** The same, and also every person of the account. */
  staff: MiddlewareHandler<AppEnv>;
  adminToken: string | null;
  repository: Repository;
}

const name = z.string().trim().min(1).max(100);

const country = z.string().min(1).nullable();

export const payoutBody = z.object({
  address: z.string(),
  memo: z
    .object({ type: z.enum(["id", "text"]), value: z.string() })
    .nullable()
    .optional(),
});

export const createStoreBody = z.object({ name, country: country.optional() });

export const updateStoreBody = z.object({
  name: name.optional(),
  country: country.optional(),
  description: z.string().trim().max(200).optional(),
  shop_enabled: z.boolean().optional(),
});

const accountJson = (account: Account) => ({
  id: account.id,
  name: account.name,
  payout_address: account.payoutDestinations[STELLAR_TESTNET] ?? null,
  collected_this_month: formatUsdc(account.collectedThisMonth),
  created_at: account.createdAt.toISOString(),
});

const storeJson = (store: Store) => ({
  id: store.id,
  account_id: store.accountId,
  name: store.name,
  country: store.country,
  description: store.description,
  is_default: store.isDefault,
  shop_enabled: store.shopEnabled,
  created_at: store.createdAt.toISOString(),
});

export function mountRoutes(app: Hono<AppEnv>, { merchant, staff, adminToken, repository }: RouteDeps): void {
  // Testnet bootstrap: the admin creates a merchant account. The API key is returned only here.
  app.post("/v1/accounts", requireAdmin({ adminToken }), async (c) => {
    const body = await readJson(c, z.object({ name }));
    const apiKey = generateApiKey();
    const account = await repository.createAccount({
      id: newId("acct"),
      name: body.name,
      apiKeyId: newId("key"),
      keyHash: await hashApiKey(apiKey),
    });
    return c.json({ account: accountJson(account), api_key: apiKey }, 201);
  });

  const currentAccount = async (id: string) => {
    const account = await repository.getAccount(id);
    if (!account) throw new ApiError(401, "unauthorized", "Missing or invalid credentials");
    return account;
  };

  app.get("/v1/account", merchant, async (c) => c.json(accountJson(await currentAccount(c.get("accountId")))));

  app.put("/v1/account/payout_address", merchant, requireOwnerAccess, async (c) => {
    const body = await readJson(c, payoutBody);
    const destination = parsePayoutDestination({ address: body.address, memo: body.memo ?? null });
    const account = await repository.setPayoutDestination(c.get("accountId"), STELLAR_TESTNET, destination);
    if (!account) throw new ApiError(401, "unauthorized", "Missing or invalid credentials");
    return c.json(accountJson(account));
  });

  app.post("/v1/stores", merchant, async (c) => {
    const body = await readJson(c, createStoreBody);
    const store = await repository.createStore({
      id: newId("store"),
      accountId: c.get("accountId"),
      name: body.name,
      country: body.country ? parseCountry(body.country) : null,
    });
    return c.json(storeJson(store), 201);
  });

  app.patch("/v1/stores/:id", merchant, async (c) => {
    const body = await readJson(c, updateStoreBody);
    if (body.country) parseCountry(body.country);
    if (body.shop_enabled) await assertCanReceive(repository, c.get("accountId"));
    const { shop_enabled: shopEnabled, ...changes } = body;
    const store = await repository.updateStore(c.get("accountId"), c.req.param("id"), { ...changes, shopEnabled });
    if (!store) throw new ApiError(404, "not_found", "Store not found");
    return c.json(storeJson(store));
  });

  app.get("/v1/stores", staff, async (c) => {
    const stores = await repository.listStores(c.get("accountId"));
    return c.json({ data: stores.filter((store) => canSeeStore(c, store.id)).map(storeJson) });
  });
}
