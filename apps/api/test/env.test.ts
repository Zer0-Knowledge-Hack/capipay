import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { parseEnv } from "../src/env";
import { fakeLimiter, RECEIVING } from "./fakes";

const DB = "postgres://capipay:capipay@localhost:5432/capipay";
const TOKEN = "a".repeat(32);
const openLinkLimiter = fakeLimiter();
const checkoutLimiter = fakeLimiter();
const openIpLimiter = fakeLimiter();
const linkSessionLimiter = fakeLimiter();
const apiKeyLimiter = fakeLimiter();
const signInLimiter = fakeLimiter();
const memberLimiter = fakeLimiter();
const photoLimiter = fakeLimiter();
const base = {
  RECEIVING_ACCOUNT: RECEIVING,
  OPEN_LINK_LIMITER: openLinkLimiter,
  CHECKOUT_LIMITER: checkoutLimiter,
  OPEN_IP_LIMITER: openIpLimiter,
  LINK_SESSION_LIMITER: linkSessionLimiter,
  API_KEY_LIMITER: apiKeyLimiter,
  SIGN_IN_LIMITER: signInLimiter,
  MEMBER_LIMITER: memberLimiter,
  PHOTO_LIMITER: photoLimiter,
};

describe("parseEnv", () => {
  test("reads the database URL and the admin token", () => {
    expect(parseEnv({ ...base, DATABASE_URL: DB, ADMIN_TOKEN: TOKEN })).toEqual({
      databaseUrl: DB,
      adminToken: TOKEN,
      receivingAccount: RECEIVING,
      openLinkLimiter,
      openIpLimiter,
      linkSessionLimiter,
      checkoutLimiter,
      apiKeyLimiter,
      signInLimiter,
      memberLimiter,
      photoLimiter,
      googleClientId: null,
      pinSecret: null,
      horizonUrl: "https://horizon-testnet.stellar.org",
      paymentWatcher: undefined,
    });
  });

  test("prefers the Hyperdrive connection string when bound", () => {
    const hyperdrive = "postgres://user:pass@hyperdrive.local:5432/db";
    expect(parseEnv({ ...base, DATABASE_URL: DB, HYPERDRIVE: { connectionString: hyperdrive } }).databaseUrl).toBe(hyperdrive);
  });

  test("reads the Google client, and an empty one turns sign-in off", () => {
    expect(parseEnv({ ...base, DATABASE_URL: DB, GOOGLE_CLIENT_ID: "client" }).googleClientId).toBe("client");
    expect(parseEnv({ ...base, DATABASE_URL: DB, GOOGLE_CLIENT_ID: "" }).googleClientId).toBeNull();
  });

  test("turns PINs off when their secret is missing or shorter than 32 characters", () => {
    expect(parseEnv({ ...base, DATABASE_URL: DB, PIN_SECRET: TOKEN }).pinSecret).toBe(TOKEN);
    for (const PIN_SECRET of [undefined, "", "a".repeat(31)]) expect(parseEnv({ ...base, DATABASE_URL: DB, PIN_SECRET }).pinSecret).toBeNull();
  });

  test("fails without any database URL", () => {
    expect(() => parseEnv({ ...base, ADMIN_TOKEN: TOKEN })).toThrow(/database/i);
  });

  test("fails on a URL that is not Postgres", () => {
    expect(() => parseEnv({ ...base, DATABASE_URL: "mysql://localhost/db" })).toThrow(/database/i);
  });

  test("disables admin access when the token is missing or shorter than 32 characters", () => {
    expect(parseEnv({ ...base, DATABASE_URL: DB }).adminToken).toBeNull();
    expect(parseEnv({ ...base, DATABASE_URL: DB, ADMIN_TOKEN: "a".repeat(31) }).adminToken).toBeNull();
    expect(parseEnv({ ...base, DATABASE_URL: DB, ADMIN_TOKEN: "" }).adminToken).toBeNull();
  });

  test("fails without a valid receiving account", () => {
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, RECEIVING_ACCOUNT: undefined })).toThrow(/RECEIVING_ACCOUNT/);
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, RECEIVING_ACCOUNT: `${RECEIVING.slice(0, 55)}A` })).toThrow(/RECEIVING_ACCOUNT/);
  });

  test("fails without the rate limiting bindings", () => {
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, OPEN_LINK_LIMITER: undefined })).toThrow(/OPEN_LINK_LIMITER/);
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, CHECKOUT_LIMITER: undefined })).toThrow(/CHECKOUT_LIMITER/);
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, OPEN_IP_LIMITER: undefined })).toThrow(/OPEN_IP_LIMITER/);
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, LINK_SESSION_LIMITER: undefined })).toThrow(/LINK_SESSION_LIMITER/);
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, API_KEY_LIMITER: undefined })).toThrow(/API_KEY_LIMITER/);
  });

  describe("admin token warning", () => {
    let warn: ReturnType<typeof spyOn>;
    beforeEach(() => {
      warn = spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    test("warns once when the token is missing", () => {
      parseEnv({ ...base, DATABASE_URL: DB });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("ADMIN_TOKEN");
    });

    test("warns when the token is too short, without printing it", () => {
      parseEnv({ ...base, DATABASE_URL: DB, ADMIN_TOKEN: "short-secret" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain("short-secret");
    });

    test("stays quiet with a valid token", () => {
      parseEnv({ ...base, DATABASE_URL: DB, ADMIN_TOKEN: TOKEN });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  test("uses HORIZON_URL when set and only over https", () => {
    expect(parseEnv({ ...base, DATABASE_URL: DB, HORIZON_URL: "https://horizon.example" }).horizonUrl).toBe("https://horizon.example");
    expect(() => parseEnv({ ...base, DATABASE_URL: DB, HORIZON_URL: "http://horizon.example" })).toThrow(/HORIZON_URL/);
  });
});
