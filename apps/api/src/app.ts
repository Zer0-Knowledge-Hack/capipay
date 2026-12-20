import { DomainError } from "@capipay/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { adminTokenMatches, hashApiKey, isApiKeyFormat, parseBearer } from "./auth";

export interface AppEnv {
  Variables: { accountId: string };
}

/** An error meant for the client: its status, code and message are sent as they are. */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface AuthDeps {
  adminToken: string | null;
  findAccountIdByKeyHash(hash: string): Promise<string | null>;
}

const unauthorized = () => new ApiError(401, "unauthorized", "Missing or invalid credentials");

export function requireApiKey(auth: AuthDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = parseBearer(c.req.header("authorization"));
    if (key === null || !isApiKeyFormat(key)) throw unauthorized();
    const accountId = await auth.findAccountIdByKeyHash(await hashApiKey(key));
    if (accountId === null) throw unauthorized();
    c.set("accountId", accountId);
    await next();
  };
}

export function requireAdmin(auth: AuthDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!(await adminTokenMatches(auth.adminToken, parseBearer(c.req.header("authorization"))))) throw unauthorized();
    await next();
  };
}

/** Parses the JSON body against a Zod schema; anything malformed is a 400. */
export async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_request", "The body must be valid JSON");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    throw new ApiError(400, "invalid_request", `${where}${issue?.message ?? "Invalid body"}`);
  }
  return parsed.data;
}

const errorBody = (code: string, message: string) => ({ error: { code, message } });

/** The root app: error format, 404s and health. `mount` adds the routes. */
export function createApp(mount: (app: Hono<AppEnv>) => void = () => {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    if (error instanceof DomainError) return c.json(errorBody(error.code, error.message), 422);
    console.error(error);
    return c.json(errorBody("internal_error", "Something went wrong"), 500);
  });
  app.notFound((c) => c.json(errorBody("not_found", "Route not found"), 404));
  app.get("/health", (c) => c.json({ ok: true }));
  mount(app);
  return app;
}
