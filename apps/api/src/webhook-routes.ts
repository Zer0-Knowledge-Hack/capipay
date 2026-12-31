import { generateWebhookSecret } from "@capipay/domain";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, readJson, requireOwnerAccess, type AppEnv } from "./app";
import { newId } from "./auth";
import type { WebhookDelivery, WebhookEndpoint, WebhookRepository } from "./webhook-repository";
import { parseMerchantWebhookUrl } from "./webhook-url";

export interface WebhookRouteDeps {
  merchant: MiddlewareHandler<AppEnv>;
  webhooks: WebhookRepository;
}

export const createEndpointBody = z.object({ url: z.string().max(2048) });

const endpointJson = (endpoint: WebhookEndpoint) => ({ id: endpoint.id, url: endpoint.url, created_at: endpoint.createdAt.toISOString() });

const deliveryJson = (delivery: WebhookDelivery) => ({
  id: delivery.id,
  type: delivery.type,
  session_id: delivery.sessionId,
  status: delivery.status,
  created_at: delivery.createdAt.toISOString(),
  next_attempt_at: delivery.status === "pending" ? delivery.nextAttemptAt.toISOString() : null,
  attempts: delivery.attempts.map((attempt) => ({
    attempted_at: new Date(attempt.attemptedAt).toISOString(),
    response_status: attempt.responseStatus,
    error: attempt.error,
    duration_ms: attempt.durationMs,
  })),
});

export function mountWebhookRoutes(app: Hono<AppEnv>, { merchant, webhooks }: WebhookRouteDeps): void {
  app.post("/v1/webhook_endpoints", merchant, requireOwnerAccess, async (c) => {
    const url = parseMerchantWebhookUrl((await readJson(c, createEndpointBody)).url);
    const secret = generateWebhookSecret((length) => crypto.getRandomValues(new Uint8Array(length)));
    const endpoint = await webhooks.createEndpoint({ id: newId("we"), accountId: c.get("accountId"), url, secret });
    // The only response that ever carries the secret.
    return c.json({ ...endpointJson(endpoint), secret }, 201);
  });

  app.get("/v1/webhook_endpoints", merchant, requireOwnerAccess, async (c) =>
    c.json({ data: (await webhooks.listEndpoints(c.get("accountId"))).map(endpointJson) }),
  );

  app.get("/v1/webhook_endpoints/:id/deliveries", merchant, requireOwnerAccess, async (c) => {
    const deliveries = await webhooks.listDeliveries(c.get("accountId"), c.req.param("id"));
    if (!deliveries) throw new ApiError(404, "not_found", "Webhook endpoint not found");
    return c.json({ data: deliveries.map(deliveryJson) });
  });

  app.delete("/v1/webhook_endpoints/:id", merchant, requireOwnerAccess, async (c) => {
    const id = c.req.param("id");
    if (!(await webhooks.deleteEndpoint(c.get("accountId"), id))) throw new ApiError(404, "not_found", "Webhook endpoint not found");
    return c.json({ id, deleted: true });
  });
}
