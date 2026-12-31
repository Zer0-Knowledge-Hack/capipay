import { API_KEY_SCOPES } from "@capipay/domain";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { ApiKey, ApiKeyRepository, KeyActor } from "./api-key-repository";
import { ApiError, readJson, requireOwnerKey, unauthorized, type AppEnv } from "./app";
import { generateApiKey, hashApiKey, newId } from "./auth";

export interface ApiKeyRouteDeps {
  merchant: MiddlewareHandler<AppEnv>;
  keys: ApiKeyRepository;
}

// The scope has no default: whoever creates a key says what it may do.
export const createKeyBody = z.object({ name: z.string().trim().min(1).max(100), scope: z.enum(API_KEY_SCOPES) });

const apiKeyJson = (key: ApiKey) => ({
  id: key.id,
  name: key.name,
  scope: key.scope,
  created_at: key.createdAt.toISOString(),
  revoked_at: key.revokedAt?.toISOString() ?? null,
});

// Only after `requireOwnerKey`, so there is a key.
const actorOf = (c: Context<AppEnv>): KeyActor => ({ accountId: c.get("accountId"), keyId: c.get("apiKeyId")! });

export function mountApiKeyRoutes(app: Hono<AppEnv>, { merchant, keys }: ApiKeyRouteDeps): void {
  app.post("/v1/api_keys", merchant, requireOwnerKey, async (c) => {
    const body = await readJson(c, createKeyBody);
    const apiKey = generateApiKey();
    const key = await keys.createKey(actorOf(c), { id: newId("key"), ...body, keyHash: await hashApiKey(apiKey) });
    if (key === "actor_revoked") throw unauthorized();
    // The only response that ever carries the key itself.
    return c.json({ ...apiKeyJson(key), api_key: apiKey }, 201);
  });

  app.get("/v1/api_keys", merchant, requireOwnerKey, async (c) => c.json({ data: (await keys.listKeys(c.get("accountId"))).map(apiKeyJson) }));

  app.post("/v1/api_keys/:id/revoke", merchant, requireOwnerKey, async (c) => {
    const key = await keys.revokeKey(actorOf(c), c.req.param("id"));
    if (key === "actor_revoked") throw unauthorized();
    if (key === null) throw new ApiError(404, "not_found", "API key not found");
    return c.json(apiKeyJson(key));
  });
}
