import { signWebhook, WEBHOOK_TIMEOUT_MS, type WebhookSender } from "@capipay/domain";
import { parseMerchantWebhookUrl } from "./webhook-url";

export interface WebhookSenderOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

/**
 * Posts one signed webhook. The URL belongs to the merchant and is not trusted: it is checked again here,
 * redirects are not followed, the answer has a deadline and its body is never read.
 */
export function createWebhookSender({
  fetch: post = (url, init) => fetch(url, init),
  timeoutMs = WEBHOOK_TIMEOUT_MS,
}: WebhookSenderOptions = {}): WebhookSender {
  return {
    async send({ messageId, url, secret, payload }) {
      let target: string;
      try {
        target = parseMerchantWebhookUrl(url);
      } catch {
        return { responseStatus: null, error: "invalid_url" };
      }
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = await signWebhook(secret, messageId, timestamp, payload);
      let response: Response;
      try {
        response = await post(target, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            "content-type": "application/json",
            "user-agent": "CapiPay-Webhooks/1",
            "webhook-id": messageId,
            "webhook-timestamp": String(timestamp),
            "webhook-signature": signature,
          },
          body: payload,
        });
      } catch (error) {
        // Only the kind of failure is kept: a message from below could repeat anything that was sent.
        return { responseStatus: null, error: (error as Error).name === "TimeoutError" ? "timeout" : "connection_failed" };
      }
      // A body that cannot be cancelled changes nothing: the status is the answer.
      await response.body?.cancel().catch(() => {});
      return { responseStatus: response.status, error: null };
    },
  };
}
