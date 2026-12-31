import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { ApiError, readJson, unauthorized, type AppEnv } from "./app";
import { generateToken, isTokenFormat, newId, sha256Hex } from "./auth";
import type { MemberRepository } from "./member-repository";
import { memberJson, profileJson } from "./member-routes";
import { deviceHash, openSession, sessionHash } from "./member-session";
import { isAcceptablePin, type HashPin } from "./pin";
import type { Invitation, TeamRepository } from "./team-repository";

const INVITATION_TTL_SECONDS = 7 * 24 * 60 * 60;
const PIN_TRIES = 5;
const PIN_LOCK_SECONDS = 15 * 60;

const id = z.string().min(1).max(100);
const token = z.string().refine(isTokenFormat, "Not a valid invitation");
/** A PIN that somebody chooses. One that somebody types to enter only has to be compared. */
const newPin = z.string().refine(isAcceptablePin, "Use six digits that are not easy to guess");
const typedPin = z.string().max(20);
const inviteBody = z.object({
  name: z.string().trim().min(1).max(100),
  role: z.enum(["manager", "cashier"]),
  store_ids: z.array(id).min(1).max(100),
});

const invitationJson = (i: Invitation) => ({
  id: i.id,
  member_id: i.memberId,
  name: i.name,
  role: i.role,
  store_ids: i.storeIds,
  expires_at: i.expiresAt.toISOString(),
});

const invitationGone = () => new ApiError(404, "not_found", "This invitation does not work anymore, ask for another one");
const memberNotFound = () => new ApiError(404, "not_found", "Person not found");

export interface TeamRouteDeps {
  beforeSignIn: MiddlewareHandler<AppEnv>;
  signedIn: MiddlewareHandler<AppEnv>;
  owner: MiddlewareHandler<AppEnv>;
  members: MemberRepository;
  team: TeamRepository;
  /** Null when no secret is configured: nobody can use a PIN. */
  hashPin: HashPin | null;
}

export function mountTeamRoutes(app: Hono<AppEnv>, { beforeSignIn, signedIn, owner, members, team, hashPin }: TeamRouteDeps): void {
  const pins = (): HashPin => {
    if (!hashPin) throw new ApiError(503, "pin_unavailable", "PINs are not available right now");
    return hashPin;
  };

  async function checkPin(memberId: string, pin: string): Promise<void> {
    const hash = await pins()(memberId, pin);
    const expected = await team.takePinTry(memberId, PIN_TRIES, PIN_LOCK_SECONDS);
    if (expected === null) throw new ApiError(429, "pin_locked", "Too many wrong tries, wait 15 minutes");
    if (expected !== hash) throw new ApiError(401, "wrong_pin", "The PIN is not right");
    await team.clearPinTries(memberId);
  }

  /** The token is returned only here. The page puts it in the link that the owner shares. */
  async function newInvitationToken() {
    const secret = generateToken();
    return { secret, row: { id: newId("inv"), tokenHash: await sha256Hex(secret), ttlSeconds: INVITATION_TTL_SECONDS } };
  }

  app.get("/v1/members", owner, async (c) => {
    const accountId = c.get("accountId");
    const [people, invitations] = [await team.listMembers(accountId), await team.listInvitations(accountId)];
    return c.json({ members: people.map(memberJson), invitations: invitations.map(invitationJson) });
  });

  app.post("/v1/members/invitations", owner, async (c) => {
    pins();
    const body = await readJson(c, inviteBody);
    const { secret, row } = await newInvitationToken();
    const invitation = await team.invite({
      ...row,
      accountId: c.get("accountId"),
      memberId: newId("mem"),
      role: body.role,
      name: body.name,
      storeIds: [...new Set(body.store_ids)],
    });
    if (!invitation) throw new ApiError(422, "invalid_store", "The store does not exist on this account");
    return c.json({ invitation: invitationJson(invitation), token: secret }, 201);
  });

  app.delete("/v1/members/invitations/:id", owner, async (c) => {
    if (!(await team.cancelInvitation(c.get("accountId"), c.req.param("id")))) throw new ApiError(404, "not_found", "Invitation not found");
    return c.json({ id: c.req.param("id"), deleted: true });
  });

  app.post("/v1/members/:id/remove", owner, async (c) => {
    if (!(await team.remove(c.get("accountId"), c.req.param("id")))) throw memberNotFound();
    return c.json({ id: c.req.param("id"), removed: true });
  });

  app.post("/v1/members/:id/reset_access", owner, async (c) => {
    pins();
    const { secret, row } = await newInvitationToken();
    const invitation = await team.resetAccess({ ...row, accountId: c.get("accountId"), memberId: c.req.param("id") });
    if (!invitation) throw memberNotFound();
    return c.json({ invitation: invitationJson(invitation), token: secret }, 201);
  });

  // The token travels in the body, never in the path, so it stays out of the logs.
  app.post("/v1/auth/invitation", beforeSignIn, async (c) => {
    const body = await readJson(c, z.object({ token }));
    const invitation = await team.findInvitation(await sha256Hex(body.token));
    if (!invitation) throw invitationGone();
    return c.json({ account: { name: invitation.accountName }, name: invitation.name, role: invitation.role });
  });

  app.post("/v1/auth/invitation/accept", beforeSignIn, async (c) => {
    const hash = pins();
    const body = await readJson(c, z.object({ token, pin: newPin }));
    const tokenHash = await sha256Hex(body.token);
    const memberId = await team.invitedMemberId(tokenHash);
    let member = memberId === null ? null : await team.accept(tokenHash, await hash(memberId, body.pin));
    if (!member) {
      member = await team.justAccepted(tokenHash);
      if (!member) throw invitationGone();
      // It has a PIN now, so this counts as any other try.
      await checkPin(member.id, body.pin);
    }
    await openSession(c, members, member, "invitation");
    return c.json(profileJson(member), 201);
  });

  app.get("/v1/auth/device", beforeSignIn, async (c) => {
    const device = await deviceHash(c);
    const people = device === null ? [] : await members.listOnDevice(device);
    return c.json({ members: people.map((m) => ({ id: m.id, name: m.name, role: m.role })) });
  });

  app.post("/v1/auth/unlock", beforeSignIn, async (c) => {
    pins();
    const body = await readJson(c, z.object({ member_id: id, pin: typedPin }));
    const device = await deviceHash(c);
    const member = device === null ? undefined : (await members.listOnDevice(device)).find((m) => m.id === body.member_id);
    if (!member) throw unauthorized();
    await checkPin(member.id, body.pin);
    await openSession(c, members, member, "pin");
    return c.json(profileJson(member));
  });

  app.put("/v1/auth/pin", signedIn, async (c) => {
    const hash = pins();
    const member = c.get("member")!;
    const body = await readJson(c, z.object({ pin: newPin, current_pin: typedPin.optional() }));
    // Google just proved who they are, which is also how a forgotten PIN is replaced. An older session does not:
    // whoever finds the page open could choose a PIN and come back as the owner.
    if (!member.recentGoogle) {
      if (!member.hasPin) throw new ApiError(401, "google_required", "Sign in with Google again to choose a PIN");
      if (body.current_pin === undefined) throw new ApiError(401, "wrong_pin", "Enter your current PIN");
      await checkPin(member.id, body.current_pin);
    }
    if (!(await team.setPin(member, await hash(member.id, body.pin), (await sessionHash(c))!))) throw unauthorized();
    return c.json({ has_pin: true });
  });
}
