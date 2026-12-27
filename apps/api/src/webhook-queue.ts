import type { WebhookQueue } from "@capipay/domain";

/** The producer side of the Cloudflare Queues binding, as far as the Worker uses it. */
export interface QueueBinding {
  sendBatch(messages: { body: string }[]): Promise<unknown>;
}

/** What the queue hands to the consumer, as far as the Worker uses it. */
export interface QueueBatch {
  messages: readonly { body: unknown; ack(): void }[];
}

export function createWebhookQueue(binding: QueueBinding): WebhookQueue {
  return {
    async enqueue(deliveryIds) {
      await binding.sendBatch(deliveryIds.map((body) => ({ body })));
    },
  };
}

/**
 * Handles the messages of a batch at the same time and acknowledges each one as it ends. A message that fails is
 * acknowledged too: its delivery stays pending in the database, which queues it again.
 */
export async function consumeWebhookBatch(batch: QueueBatch, deliver: (id: string) => Promise<unknown>): Promise<void> {
  await Promise.all(
    batch.messages.map(async (message) => {
      try {
        if (typeof message.body === "string") await deliver(message.body);
      } catch (error) {
        console.error(`webhook delivery ${String(message.body)} failed: ${error instanceof Error ? error.message : "unknown error"}`);
      }
      message.ack();
    }),
  );
}
