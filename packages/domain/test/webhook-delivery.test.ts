import { describe, expect, test } from "bun:test";
import { MAX_WEBHOOK_ATTEMPTS, webhookAttemptResult, WEBHOOK_RETRY_DELAYS_MS, WEBHOOK_TIMEOUT_MS } from "../src";

describe("webhookAttemptResult", () => {
  test("any 2xx answer delivers it", () => {
    for (const status of [200, 201, 204, 299]) expect(webhookAttemptResult(status, 1)).toEqual({ status: "delivered" });
    expect(webhookAttemptResult(200, MAX_WEBHOOK_ATTEMPTS)).toEqual({ status: "delivered" });
  });

  test("any other answer, or none, is retried", () => {
    for (const status of [null, 101, 199, 300, 302, 400, 404, 410, 429, 500, 503]) {
      expect(webhookAttemptResult(status, 1)).toEqual({ status: "pending", delayMs: 60_000 });
    }
  });

  test("each delay is longer than the one before, up to the last attempt, which fails", () => {
    const delays = WEBHOOK_RETRY_DELAYS_MS.map((_, i) => webhookAttemptResult(500, i + 1));
    expect(delays).toEqual(WEBHOOK_RETRY_DELAYS_MS.map((delayMs) => ({ status: "pending", delayMs })));
    expect([...WEBHOOK_RETRY_DELAYS_MS]).toEqual([...WEBHOOK_RETRY_DELAYS_MS].sort((a, b) => a - b));
    expect(new Set(WEBHOOK_RETRY_DELAYS_MS).size).toBe(WEBHOOK_RETRY_DELAYS_MS.length);
    expect(MAX_WEBHOOK_ATTEMPTS).toBe(8);
    expect(webhookAttemptResult(500, MAX_WEBHOOK_ATTEMPTS)).toEqual({ status: "failed" });
    expect(webhookAttemptResult(null, MAX_WEBHOOK_ATTEMPTS + 1)).toEqual({ status: "failed" });
  });

  test("an answer has ten seconds to arrive", () => {
    expect(WEBHOOK_TIMEOUT_MS).toBe(10_000);
  });
});
