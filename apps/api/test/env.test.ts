import { describe, expect, test } from "bun:test";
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
});
