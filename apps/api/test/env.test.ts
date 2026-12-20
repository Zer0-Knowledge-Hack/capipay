import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { parseEnv } from "../src/env";

const DB = "postgres://capipay:capipay@localhost:5432/capipay";
const TOKEN = "a".repeat(32);

describe("parseEnv", () => {
  test("reads the database URL and the admin token", () => {
    expect(parseEnv({ DATABASE_URL: DB, ADMIN_TOKEN: TOKEN })).toEqual({ databaseUrl: DB, adminToken: TOKEN });
  });

  test("prefers the Hyperdrive connection string when bound", () => {
    const hyperdrive = "postgres://user:pass@hyperdrive.local:5432/db";
    expect(parseEnv({ DATABASE_URL: DB, HYPERDRIVE: { connectionString: hyperdrive } }).databaseUrl).toBe(hyperdrive);
  });

  test("fails without any database URL", () => {
    expect(() => parseEnv({ ADMIN_TOKEN: TOKEN })).toThrow(/database/i);
  });

  test("fails on a URL that is not Postgres", () => {
    expect(() => parseEnv({ DATABASE_URL: "mysql://localhost/db" })).toThrow(/database/i);
  });

  test("disables admin access when the token is missing or shorter than 32 characters", () => {
    expect(parseEnv({ DATABASE_URL: DB }).adminToken).toBeNull();
    expect(parseEnv({ DATABASE_URL: DB, ADMIN_TOKEN: "a".repeat(31) }).adminToken).toBeNull();
    expect(parseEnv({ DATABASE_URL: DB, ADMIN_TOKEN: "" }).adminToken).toBeNull();
  });

  describe("admin token warning", () => {
    let warn: ReturnType<typeof spyOn>;
    beforeEach(() => {
      warn = spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    test("warns once when the token is missing", () => {
      parseEnv({ DATABASE_URL: DB });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("ADMIN_TOKEN");
    });

    test("warns when the token is too short, without printing it", () => {
      parseEnv({ DATABASE_URL: DB, ADMIN_TOKEN: "short-secret" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain("short-secret");
    });

    test("stays quiet with a valid token", () => {
      parseEnv({ DATABASE_URL: DB, ADMIN_TOKEN: TOKEN });
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
