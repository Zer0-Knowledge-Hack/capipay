import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ApiError, clientIp, enforce, unauthorized, type AppEnv } from "./app";
import { generateToken, isTokenFormat, newId, sha256Hex } from "./auth";
import type { RateLimiter } from "./env";
import type { Member, MemberRepository, SignInMethod } from "./member-repository";

const SESSION_COOKIE = "capipay_session";
const DEVICE_COOKIE = "capipay_device";
const DAY_SECONDS = 24 * 60 * 60;
const DEVICE_TTL_SECONDS = 365 * DAY_SECONDS;
/** A PIN opens a shift. Google and an invitation prove more, and last longer. */
const SESSION_TTL_SECONDS: Record<SignInMethod, number> = { google: 30 * DAY_SECONDS, invitation: 30 * DAY_SECONDS, pin: DAY_SECONDS / 2 };

// `__Host-`: only this exact host can set it, and only over https.
export const COOKIE = { httpOnly: true, secure: true, sameSite: "Strict", path: "/", prefix: "host" } as const;

/** A browser adds the cookie by itself, so a change must also prove that it comes from our own page. */
function assertSameOrigin(c: Context): void {
  if (c.req.header("sec-fetch-site") !== "same-origin") {
    throw new ApiError(403, "cross_site_request", "This request must come from the CapiPay page");
  }
}

function readToken(c: Context, cookie: string): string | null {
  const token = getCookie(c, cookie, "host");
  return token !== undefined && isTokenFormat(token) ? token : null;
}

export const hasSessionCookie = (c: Context) => getCookie(c, SESSION_COOKIE, "host") !== undefined;

/** Before the person is known: only from our page, and few times per IP. */
export function beforeSignIn(limiter: RateLimiter): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    assertSameOrigin(c);
    await enforce(limiter, clientIp(c));
    await next();
  };
}

/** Lets a signed-in member in, and sets their account. */
export function requireMember(members: MemberRepository, limiter: RateLimiter): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") assertSameOrigin(c);
    const token = readToken(c, SESSION_COOKIE);
    if (token === null) throw unauthorized();
    await enforce(limiter, clientIp(c));
    const member = await members.findBySession(await sha256Hex(token));
    if (!member) throw unauthorized();
    c.set("accountId", member.accountId);
    c.set("member", member);
    await next();
  };
}

/** The same, only for the owner. Every other role is refused until a route says otherwise. */
export function requireOwner(signedIn: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> {
  return (c, next) =>
    signedIn(c, async () => {
      if (c.get("member")?.role !== "owner") throw new ApiError(403, "forbidden", "Your role cannot do this");
      await next();
    });
}

/** Signs the person in, and remembers that they entered on this device. */
export async function openSession(c: Context, members: MemberRepository, member: Member, method: SignInMethod): Promise<void> {
  const token = generateToken();
  const knownDevice = readToken(c, DEVICE_COOKIE);
  const newDevice = generateToken();
  const ttlSeconds = SESSION_TTL_SECONDS[method];
  const started = await members.startSession({
    member,
    method,
    tokenHash: await sha256Hex(token),
    ttlSeconds,
    deviceHash: await deviceHash(c),
    newDevice: { id: newId("dev"), tokenHash: await sha256Hex(newDevice) },
  });
  if (!started) throw unauthorized();
  setCookie(c, SESSION_COOKIE, token, { ...COOKIE, maxAge: ttlSeconds });
  // Sent every time, so a device in use never stops being known.
  setCookie(c, DEVICE_COOKIE, started.deviceIsNew ? newDevice : knownDevice!, { ...COOKIE, maxAge: DEVICE_TTL_SECONDS });
}

/** Null when there is no session cookie. */
export async function sessionHash(c: Context): Promise<string | null> {
  const token = readToken(c, SESSION_COOKIE);
  return token === null ? null : sha256Hex(token);
}

export async function closeSession(c: Context, members: MemberRepository): Promise<void> {
  const hash = await sessionHash(c);
  if (hash !== null) await members.endSession(hash);
  deleteCookie(c, SESSION_COOKIE, COOKIE);
}

/** Null when this browser is not a known device. */
export async function deviceHash(c: Context): Promise<string | null> {
  const token = readToken(c, DEVICE_COOKIE);
  return token === null ? null : sha256Hex(token);
}
