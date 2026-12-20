import { describe, expect, test } from "bun:test";
import { buildPayUri, DomainError, TESTNET_NETWORK_PASSPHRASE } from "../src";

const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const usdc = { code: "USDC", issuer: ISSUER };
const base = { destination: ISSUER, amount: 180_000_000n, asset: usdc, memo: 42n, networkPassphrase: TESTNET_NETWORK_PASSPHRASE };

describe("buildPayUri (SEP-7)", () => {
  test("builds a web+stellar:pay URI with amount, asset, MEMO_ID and the testnet passphrase", () => {
    expect(buildPayUri(base)).toBe(
      "web+stellar:pay" +
        `?destination=${ISSUER}` +
        "&amount=18.00" +
        "&asset_code=USDC" +
        `&asset_issuer=${ISSUER}` +
        "&memo=42" +
        "&memo_type=MEMO_ID" +
        "&network_passphrase=Test%20SDF%20Network%20%3B%20September%202015",
    );
  });

  test("keeps every decimal of the amount", () => {
    expect(buildPayUri({ ...base, amount: 1_234_567n })).toContain("&amount=0.1234567&");
  });

  test("percent-encodes the message", () => {
    expect(buildPayUri({ ...base, msg: "Café & más" })).toEndWith("&msg=Caf%C3%A9%20%26%20m%C3%A1s");
  });

  test("rejects an invalid destination, memo or message", () => {
    expect(() => buildPayUri({ ...base, destination: "GABC" })).toThrow();
    expect(() => buildPayUri({ ...base, memo: 0n })).toThrow();
    expect(() => buildPayUri({ ...base, amount: 0n })).toThrow();
    expect(() => buildPayUri({ ...base, msg: "x".repeat(301) })).toThrow();
  });

  test.each(["", "TOOLONGASSET1", "US&C", "US DC", "USD\u00c9", "a=b"])("rejects the asset code %p", (code) => {
    const attempt = () => buildPayUri({ ...base, asset: { code, issuer: ISSUER } });
    expect(attempt).toThrow(DomainError);
    expect(attempt).toThrow("asset code");
    try {
      attempt();
    } catch (error) {
      expect((error as DomainError).code).toBe("invalid_asset");
    }
  });

  test("accepts asset codes of 1 and 12 alphanumeric characters", () => {
    expect(buildPayUri({ ...base, asset: { code: "A", issuer: ISSUER } })).toContain("&asset_code=A&");
    expect(buildPayUri({ ...base, asset: { code: "ABCDEFGHIJK1", issuer: ISSUER } })).toContain("&asset_code=ABCDEFGHIJK1&");
  });
});
