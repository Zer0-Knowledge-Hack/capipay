import type { Context, Hono, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { ApiError, clientIp, enforce, readJson, unauthorized, type AppEnv } from "./app";
import { generateToken, isTokenFormat, newId, sha256Hex } from "./auth";
import type { RateLimiter } from "./env";
import type { GooglePerson, VerifyGoogle } from "./google";
import type { Member, MemberRepository } from "./member-repository";

const SESSION_COOKIE = "capipay_session";
const NONCE_COOKIE = "capipay_nonce";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const NONCE_TTL_SECONDS = 10 * 60;

// `__Host-`: only this exact host can set it, and only over https.
const COOKIE = { httpOnly: true, secure: true, sameSite: "Strict", path: "/", prefix: "host" } as const;

const signInBody = z.object({
  credential: z.string().min(1).max(8192),
  /** Only to sign up: the name of the new account. */
  business_name: z.string().trim().min(1).max(100).optional(),
});

/** A browser adds the cookie by itself, so a change must also prove that it comes from our own page. */
function assertSameOrigin(c: Context): void {
  if (c.req.header("sec-fetch-site") !== "same-origin") {
    throw new ApiError(403, "cross_site_request", "This request must come from the CapiPay page");
  }
}

export const hasSessionCookie = (c: Context) => getCookie(c, SESSION_COOKIE, "host") !== undefined;

/** Lets a signed-in member in, and sets their account. */
export function requireMember(members: MemberRepository, limiter: RateLimiter): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") assertSameOrigin(c);
    const token = getCookie(c, SESSION_COOKIE, "host");
    if (token === undefined || !isTokenFormat(token)) throw unauthorized();
    await enforce(limiter, clientIp(c));
    const member = await members.findBySession(await sha256Hex(token));
    if (!member) throw unauthorized();
    c.set("accountId", member.accountId);
    c.set("member", member);
    await next();
  };
}

export interface MemberRouteDeps {
  signedIn: MiddlewareHandler<AppEnv>;
  members: MemberRepository;
  /** Null when no Google client is configured: nobody can sign in. */
  google: { clientId: string; verify: VerifyGoogle } | null;
  signInLimiter: RateLimiter;
}

const memberJson = (member: Member) => ({
  member: { id: member.id, name: member.name, email: member.email, role: member.role },
  account: { id: member.accountId, name: member.accountName },
});

const unavailable = () => new ApiError(503, "sign_in_unavailable", "Sign-in is not available right now, try again later");

export function mountMemberRoutes(app: Hono<AppEnv>, { signedIn, members, google, signInLimiter }: MemberRouteDeps): void {
  const signIn: MiddlewareHandler<AppEnv> = async (c, next) => {
    assertSameOrigin(c);
    await enforce(signInLimiter, clientIp(c));
    await next();
  };

  // The nonce ties Google's answer to this browser, so a credential taken from somewhere else is useless.
  app.post("/v1/auth/google/start", signIn, (c) => {
    if (!google) throw unavailable();
    const nonce = generateToken();
    setCookie(c, NONCE_COOKIE, nonce, { ...COOKIE, maxAge: NONCE_TTL_SECONDS });
    return c.json({ client_id: google.clientId, nonce });
  });

  app.post("/v1/auth/google", signIn, async (c) => {
    if (!google) throw unavailable();
    const body = await readJson(c, signInBody);
    const nonce = getCookie(c, NONCE_COOKIE, "host");
    if (nonce === undefined) throw unauthorized();
    let person: GooglePerson | null;
    try {
      person = await google.verify(body.credential, nonce);
    } catch (error) {
      console.error(error);
      throw unavailable();
    }
    if (!person) throw unauthorized();

    let member = await members.findByGoogleSub(person.sub);
    let created = false;
    if (!member) {
      // The nonce stays, so the page can ask for the name and send the same credential again.
      if (body.business_name === undefined) throw new ApiError(404, "sign_up_required", "There is no account for this person yet");
      member = await members.createOwner({ accountId: newId("acct"), accountName: body.business_name, memberId: newId("mem"), person });
      created = member !== null;
      // Null: another request of the same person created it first.
      member ??= await members.findByGoogleSub(person.sub);
      if (!member) throw new Error("The account of a new member was not found");
    }

    const token = generateToken();
    await members.startSession({ tokenHash: await sha256Hex(token), memberId: member.id, ttlSeconds: SESSION_TTL_SECONDS });
    deleteCookie(c, NONCE_COOKIE, COOKIE);
    setCookie(c, SESSION_COOKIE, token, { ...COOKIE, maxAge: SESSION_TTL_SECONDS });
    return c.json(memberJson(member), created ? 201 : 200);
  });

  app.get("/v1/auth/me", signedIn, (c) => c.json(memberJson(c.get("member")!)));

  app.post("/v1/auth/sign_out", signedIn, async (c) => {
    await members.endSession(await sha256Hex(getCookie(c, SESSION_COOKIE, "host")!));
    deleteCookie(c, SESSION_COOKIE, COOKIE);
    return c.json({ signed_out: true });
  });
}
