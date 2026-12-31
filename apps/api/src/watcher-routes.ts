import type { Hono } from "hono";
import { z } from "zod";
import { ApiError, readJson, requireAdmin, type AppEnv } from "./app";
import type { AlarmNamespace } from "./env";

export interface WatcherRouteDeps {
  adminToken: string | null;
  watcher: AlarmNamespace | undefined;
}

/** A Horizon paging token. */
const body = z.object({ cursor: z.string().regex(/^\d{1,19}$/, "Expected a Horizon paging token") });

export function mountWatcherRoutes(app: Hono<AppEnv>, { adminToken, watcher }: WatcherRouteDeps): void {
  // For a maintainer, after a network reset or a change of Horizon: see the testnet deployment runbook.
  app.post("/v1/watcher/cursor", requireAdmin({ adminToken }), async (c) => {
    const { cursor } = await readJson(c, body);
    if (!watcher) throw new ApiError(503, "watcher_unavailable", "The payment watcher is not available");
    const res = await watcher
      .get(watcher.idFromName("testnet"))
      .fetch("https://watcher/cursor", { method: "POST", body: JSON.stringify({ cursor }) });
    return new Response(res.body, res);
  });
}
