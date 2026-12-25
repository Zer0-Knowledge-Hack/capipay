import { parsePayoutDestination } from "@capipay/domain";
import type { Hono } from "hono";
import { z } from "zod";
import { ApiError, readJson, requireAdmin, requireApiKey, type AppEnv } from "./app";
import { generateApiKey, hashApiKey, newId } from "./auth";
import { STELLAR_TESTNET } from "./networks";
import type { Account, Repository, Store } from "./repository";

export interface RouteDeps {
  adminToken: string | null;
  repository: Repository;
}

const name = z.string().trim().min(1).max(100);

const payoutBody = z.object({
  address: z.string(),
  memo: z
    .object({ type: z.enum(["id", "text"]), value: z.string() })
    .nullable()
    .optional(),
});

const accountJson = (account: Account) => ({
  id: account.id,
  name: account.name,
  payout_address: account.payoutDestinations[STELLAR_TESTNET] ?? null,
  created_at: account.createdAt.toISOString(),
});

const storeJson = (store: Store) => ({
  id: store.id,
  account_id: store.accountId,
  name: store.name,
  created_at: store.createdAt.toISOString(),
});

export function mountRoutes(app: Hono<AppEnv>, { adminToken, repository }: RouteDeps): void {
  const auth = { adminToken, findAccountIdByKeyHash: (hash: string) => repository.findAccountIdByKeyHash(hash) };
  const merchant = requireApiKey(auth);

  // Testnet bootstrap: the admin creates a merchant account. The API key is returned only here.
  app.post("/v1/accounts", requireAdmin(auth), async (c) => {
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

  app.put("/v1/account/payout_address", merchant, async (c) => {
    const body = await readJson(c, payoutBody);
    const destination = parsePayoutDestination({ address: body.address, memo: body.memo ?? null });
    const account = await repository.setPayoutDestination(c.get("accountId"), STELLAR_TESTNET, destination);
    if (!account) throw new ApiError(401, "unauthorized", "Missing or invalid credentials");
    return c.json(accountJson(account));
  });

  app.post("/v1/stores", merchant, async (c) => {
    const body = await readJson(c, z.object({ name }));
    const store = await repository.createStore({ id: newId("store"), accountId: c.get("accountId"), name: body.name });
    return c.json(storeJson(store), 201);
  });

  app.get("/v1/stores", merchant, async (c) => c.json({ data: (await repository.listStores(c.get("accountId"))).map(storeJson) }));
}
