import { DomainError, type ApiKeyScope } from "@capipay/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { adminTokenMatches, hashApiKey, isApiKeyFormat, parseBearer } from "./auth";
import type { RateLimiter } from "./env";
import type { Member } from "./member-repository";

export interface AppEnv {
  /**
   * `member` is set only for a signed-in person, never for an API key. `apiKeyId` and `apiKeyScope` are set only for
   * an API key, never for a person.
   */
  Variables: { accountId: string; member?: Member; apiKeyId?: string; apiKeyScope?: ApiKeyScope };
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

/** An API key that is not revoked. */
export interface ActiveApiKey {
  id: string;
  accountId: string;
  scope: ApiKeyScope;
}

export interface ApiKeyDeps {
  /** Requests with an API key: per client IP. Runs before the key is looked up. */
  apiKeyLimiter: RateLimiter;
  findApiKeyByHash(hash: string): Promise<ActiveApiKey | null>;
}

/**
 * Cloudflare always sets `cf-connecting-ip` in production. A request without it (local dev, or a bypass of
 * the edge) falls into one shared "unknown" bucket: it fails closed, so those clients limit each other
 * instead of being unlimited.
 */
export const clientIp = (c: Context) => c.req.header("cf-connecting-ip") ?? "unknown";

export async function enforce(limiter: RateLimiter, key: string): Promise<void> {
  if (!(await limiter.limit({ key })).success) {
    throw new ApiError(429, "rate_limited", "Too many requests, try again in a minute");
  }
}

export const unauthorized = () => new ApiError(401, "unauthorized", "Missing or invalid credentials");

export function requireApiKey(auth: ApiKeyDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = parseBearer(c.req.header("authorization"));
    if (key === null || !isApiKeyFormat(key)) throw unauthorized();
    await enforce(auth.apiKeyLimiter, clientIp(c));
    const found = await auth.findApiKeyByHash(await hashApiKey(key));
    if (found === null) throw unauthorized();
    c.set("accountId", found.accountId);
    c.set("apiKeyId", found.id);
    c.set("apiKeyScope", found.scope);
    await next();
  };
}

const insufficientScope = () => new ApiError(403, "insufficient_scope", "This needs an API key with the owner scope");

/** Goes after the merchant check, on whatever a key kept in a merchant's server must not do. A signed-in owner passes. */
export const requireOwnerAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("member")?.role !== "owner" && c.get("apiKeyScope") !== "owner") throw insufficientScope();
  await next();
};

/** The same, only for an API key: a signed-in person does not manage the keys yet. */
export const requireOwnerKey: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("apiKeyScope") !== "owner") throw insufficientScope();
  await next();
};

export function requireAdmin(auth: { adminToken: string | null }): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!(await adminTokenMatches(auth.adminToken, parseBearer(c.req.header("authorization"))))) throw unauthorized();
    await next();
  };
}

/** The stores that the person can use, or null for all of them: an owner or an API key. */
export function storeScope(c: Context<AppEnv>): string[] | null {
  const member = c.get("member");
  return member === undefined || member.role === "owner" ? null : member.storeIds;
}

const invalidStore = () => new ApiError(422, "invalid_store", "The store does not exist on this account");

/** The store of a new sale. Null: the default one of the account, which only somebody with every store can use. */
export async function chooseStore(c: Context<AppEnv>, requested: string | null, exists: (id: string) => Promise<boolean>): Promise<string | null> {
  const scope = storeScope(c);
  if (scope === null) {
    if (requested !== null && !(await exists(requested))) throw invalidStore();
    return requested;
  }
  if (requested !== null) {
    if (!scope.includes(requested)) throw invalidStore();
    return requested;
  }
  if (scope.length !== 1) throw new ApiError(422, "store_required", "Say which of your stores this is for");
  return scope[0]!;
}

export const canSeeStore = (c: Context<AppEnv>, storeId: string): boolean => storeScope(c)?.includes(storeId) ?? true;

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

/**
 * Code and fallback message for the statuses Hono middleware raises itself (`bodyLimit` answers 413 with an
 * empty message). Any other status is `http_error`.
 */
const HTTP_ERRORS: Partial<Record<number, { code: string; message: string }>> = {
  400: { code: "invalid_request", message: "Invalid request" },
  413: { code: "payload_too_large", message: "Payload Too Large" },
};

/** The root app: error format, 404s and health. `mount` adds the routes. */
export function createApp(mount: (app: Hono<AppEnv>) => void = () => {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(errorBody(error.code, error.message), error.status);
    if (error instanceof DomainError) {
      // A transition that is not allowed conflicts with the session's current state; other rule breaks are 422.
      return c.json(errorBody(error.code, error.message), error.code === "invalid_transition" ? 409 : 422);
    }
    if (error instanceof HTTPException) {
      const status = error.status as ContentfulStatusCode;
      const known = HTTP_ERRORS[status];
      return c.json(errorBody(known?.code ?? "http_error", error.message || known?.message || "Request failed"), status);
    }
    console.error(error);
    return c.json(errorBody("internal_error", "Something went wrong"), 500);
  });
  app.notFound((c) => c.json(errorBody("not_found", "Route not found"), 404));
  app.get("/health", (c) => c.json({ ok: true }));
  mount(app);
  return app;
}
