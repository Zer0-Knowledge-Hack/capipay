import type { Hono } from "hono";
import type { Sql } from "postgres";
import { createApp, type AppEnv } from "./app";
import type { Config } from "./env";
import { createRepository } from "./repository";
import { mountRoutes } from "./routes";

/** Wires the adapters into the app. The only place that knows every concrete dependency. */
export function buildApp(config: Config, sql: Sql): Hono<AppEnv> {
  return createApp((app) => mountRoutes(app, { adminToken: config.adminToken, repository: createRepository(sql) }));
}
