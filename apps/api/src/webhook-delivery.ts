import { webhookAttemptResult, type WebhookAttemptResult, type WebhookQueue, type WebhookSender } from "@capipay/domain";
import type { WebhookDeliveryRepository } from "./webhook-delivery-repository";

/** The most one queue batch call accepts. */
export const DISPATCH_LIMIT = 100;

/** Puts the due deliveries on the queue and returns how many. If the queue fails, they are queued again later. */
export async function dispatchWebhooks(deps: { deliveries: WebhookDeliveryRepository; queue: WebhookQueue }): Promise<number> {
  const ids = await deps.deliveries.takeDue(DISPATCH_LIMIT);
  if (ids.length > 0) await deps.queue.enqueue(ids);
  return ids.length;
}

/** Makes one attempt for a queued delivery. `skipped` means there was nothing to do with this message. */
export async function deliverWebhook(
  deps: { deliveries: WebhookDeliveryRepository; sender: WebhookSender },
  id: string,
): Promise<WebhookAttemptResult["status"] | "skipped"> {
  const claim = await deps.deliveries.claim(id);
  if (!claim) return "skipped";
  const started = Date.now();
  const response = await deps.sender.send(claim);
  const result = webhookAttemptResult(response.responseStatus, claim.attempts + 1);
  return (await deps.deliveries.record(claim, response, result, Date.now() - started)) ? result.status : "skipped";
}
