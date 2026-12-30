import { describe, expect, test } from "bun:test";
import { generateWebhookSecret, parseWebhookUrl, sessionEventPayload, signWebhook } from "../src";

describe("signWebhook", () => {
  // The fixed values of the official Standard Webhooks libraries (standard-webhooks/standard-webhooks).
  test("matches the official test values", async () => {
    const signature = await signWebhook("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    expect(signature).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });
});

test("generateWebhookSecret encodes 24 random bytes", () => {
  const secret = generateWebhookSecret((length) => new Uint8Array(length).fill(255));
  expect(secret).toBe(`whsec_${"/".repeat(32)}`);
});

test("sessionEventPayload describes the change with decimal amounts", () => {
  const payload = sessionEventPayload({
    sessionId: "cs_1",
    from: "pending",
    to: "paid",
    at: new Date("2026-12-25T10:00:00Z"),
    amount: 180_000_000n,
    paidTotal: 180_000_000n,
    overpaidAmount: 0n,
    storeId: null,
    paymentLinkId: "plink_1",
  });
  expect(JSON.parse(payload)).toEqual({
    type: "checkout_session.paid",
    timestamp: "2026-12-25T10:00:00.000Z",
    data: {
      id: "cs_1",
      status: "paid",
      previous_status: "pending",
      amount: "18.00",
      paid_total: "18.00",
      overpaid_amount: "0.00",
      currency: "USDC",
      store_id: null,
      payment_link_id: "plink_1",
    },
  });
});

describe("parseWebhookUrl", () => {
  for (const url of [
    "https://example.com/hooks",
    "https://api.shop.pe:8443/a?b=1",
    "https://93.184.216.34/",
    "https://[2606:4700::1111]/",
    "https://[3fff:1000::1]/",
  ]) {
    test(`accepts ${url}`, () => expect(parseWebhookUrl(url)).toBe(new URL(url).href));
  }

  for (const url of [
    "http://example.com/",
    "ftp://example.com/",
    "not a url",
    "https://user:pass@example.com/",
    "https://localhost/",
    "https://localhost./",
    "https://db.internal/",
    "https://printer.local/",
    "https://intranet/",
    "https://127.0.0.1/",
    "https://2130706433/",
    "https://0.0.0.0/",
    "https://10.1.2.3/",
    "https://100.64.0.1/",
    "https://169.254.169.254/",
    "https://172.16.0.1/",
    "https://192.168.1.1/",
    "https://224.0.0.1/",
    "https://[::1]/",
    "https://[::]/",
    "https://[fd00::1]/",
    "https://[fe80::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[2002:7f00:1::]/",
    "https://[64:ff9b::7f00:1]/",
    "https://[3fff::1]/",
    "https://[3fff:fff:1::1]/",
  ]) {
    test(`rejects ${url}`, () => expect(() => parseWebhookUrl(url)).toThrow(expect.objectContaining({ code: "invalid_webhook_url" })));
  }

  const own = ["pay.example.com"];
  for (const url of [
    "https://pay.example.com/a",
    "https://PAY.Example.COM/",
    "https://pay.example.com./",
    "https://pay.example.com:8443/",
    "https://preview.pay.example.com/",
    "https://a.b.pay.example.com./",
  ]) {
    test(`rejects the gateway's own ${url}`, () =>
      expect(() => parseWebhookUrl(url, own)).toThrow(expect.objectContaining({ code: "invalid_webhook_url" })));
  }

  for (const url of ["https://otherpay.example.com/", "https://pay.example.com.merchant.net/", "https://example.com/"]) {
    test(`accepts ${url} beside the gateway's own host`, () => expect(parseWebhookUrl(url, own)).toBe(new URL(url).href));
  }
});
