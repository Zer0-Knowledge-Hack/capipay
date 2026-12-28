import type { Hono, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { ApiError, readJson, unauthorized, type AppEnv } from "./app";
import { generateToken, newId } from "./auth";
import type { GooglePerson, VerifyGoogle } from "./google";
import type { Member, MemberRepository } from "./member-repository";
import { closeSession, COOKIE, deviceHash, openSession } from "./member-session";

const NONCE_COOKIE = "capipay_nonce";
const NONCE_TTL_SECONDS = 10 * 60;

const signInBody = z.object({
  credential: z.string().min(1).max(8192),
  /** Only to sign up: the name of the new account. */
  business_name: z.string().trim().min(1).max(100).optional(),
});

export interface MemberRouteDeps {
  beforeSignIn: MiddlewareHandler<AppEnv>;
  signedIn: MiddlewareHandler<AppEnv>;
  members: MemberRepository;
  /** Null when no Google client is configured: nobody can sign in with it. */
  google: { clientId: string; verify: VerifyGoogle } | null;
}

export const memberJson = (member: Member) => ({
  id: member.id,
  name: member.name,
  email: member.email,
  role: member.role,
  store_ids: member.storeIds,
  has_pin: member.hasPin,
});

/** Who is signed in, and where. */
export const profileJson = (member: Member) => ({
  member: memberJson(member),
  account: { id: member.accountId, name: member.accountName },
});

const unavailable = () => new ApiError(503, "sign_in_unavailable", "Sign-in is not available right now, try again later");

export function mountMemberRoutes(app: Hono<AppEnv>, { beforeSignIn, signedIn, members, google }: MemberRouteDeps): void {
  // The nonce ties Google's answer to this browser, so a credential taken from somewhere else is useless.
  app.post("/v1/auth/google/start", beforeSignIn, (c) => {
    if (!google) throw unavailable();
    const nonce = generateToken();
    setCookie(c, NONCE_COOKIE, nonce, { ...COOKIE, maxAge: NONCE_TTL_SECONDS });
    return c.json({ client_id: google.clientId, nonce });
  });

  app.post("/v1/auth/google", beforeSignIn, async (c) => {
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

    let member = await members.signInWithGoogle(person);
    let created = false;
    if (!member) {
      // The nonce stays, so the page can ask for the name and send the same credential again.
      if (body.business_name === undefined) throw new ApiError(404, "sign_up_required", "There is no account for this person yet");
      member = await members.createOwner({ accountId: newId("acct"), accountName: body.business_name, memberId: newId("mem"), person });
      created = member !== null;
      // Null: another request of the same person created it first.
      member ??= await members.signInWithGoogle(person);
      if (!member) throw new Error("The account of a new member was not found");
    }

    deleteCookie(c, NONCE_COOKIE, COOKIE);
    await openSession(c, members, member, "google");
    return c.json(profileJson(member), created ? 201 : 200);
  });

  app.get("/v1/auth/me", signedIn, (c) => c.json(profileJson(c.get("member")!)));

  // The device still knows the person, so their PIN lets them back in.
  app.post("/v1/auth/sign_out", signedIn, async (c) => {
    await closeSession(c, members);
    return c.json({ signed_out: true });
  });

  /** For a device that is not theirs: signs out, and their PIN stops working here. */
  app.post("/v1/auth/device/forget", signedIn, async (c) => {
    const device = await deviceHash(c);
    if (device !== null) await members.removeFromDevice(device, c.get("member")!.id);
    await closeSession(c, members);
    return c.json({ signed_out: true });
  });
}
