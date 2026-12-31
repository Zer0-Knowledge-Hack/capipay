import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import type { PaymentLink, PaymentLinkRepository } from "../src/link-repository";
import { mountPublicRoutes } from "../src/public-routes";
import type { CheckoutSession, NewCheckoutSession, SessionRepository } from "../src/session-repository";
import { fakeLimiter, RECEIVING } from "./fakes";

/** The public routes over in-memory repositories, so the limits are tested without Postgres. */
function setup(limits: { openLink?: number; openIp?: number; linkSession?: number; checkout?: number } = {}) {
  const link: PaymentLink = {
    id: "plink_1",
    accountId: "acct_1",
    storeId: "store_1",
    name: "Latte",
    amount: 45_000_000n,
    sessionTtlSeconds: 900,
    active: true,
    createdAt: new Date(),
    deactivatedAt: null,
  };
  const found: string[] = [];
  const created: CheckoutSession[] = [];
  const links = {
    async findPaymentLink(id: string) {
      found.push(id);
      return id === link.id ? link : null;
    },
  } as unknown as PaymentLinkRepository;
  const sessions = {
    async createSession(s: NewCheckoutSession) {
      const session = { ...s, status: "created", paidTotal: 0n, overpaidAmount: 0n, idempotencyFingerprint: null } as CheckoutSession;
      created.push(session);
      return session;
    },
    async transition(id: string) {
      return created.find((s) => s.id === id) ?? null;
    },
    async findSession(id: string) {
      return created.find((s) => s.id === id) ?? null;
    },
  } as unknown as SessionRepository;
  const openLinkLimiter = fakeLimiter(limits.openLink);
  const openIpLimiter = fakeLimiter(limits.openIp);
  const linkSessionLimiter = fakeLimiter(limits.linkSession);
  const checkoutLimiter = fakeLimiter(limits.checkout);
  const app = createApp((a) =>
    mountPublicRoutes(a, { links, sessions, receivingAccount: RECEIVING, openLinkLimiter, openIpLimiter, linkSessionLimiter, checkoutLimiter }),
  );
  const open = (id: string, ip?: string) =>
    app.request(`/v1/public/payment_links/${id}/sessions`, { method: "POST", headers: ip ? { "cf-connecting-ip": ip } : {} });
  return { open, found, created, openLinkLimiter, openIpLimiter, linkSessionLimiter, link };
}

describe("public checkout rate limits (no database)", () => {
  test("a per-IP limit applies across links and runs before the link is looked up", async () => {
    const { open, found, openIpLimiter } = setup({ openIp: 3 });
    for (const id of ["plink_a", "plink_b", "plink_c"]) expect((await open(id, "203.0.113.7")).status).toBe(404);
    expect(found).toEqual(["plink_a", "plink_b", "plink_c"]);
    const limited = await open("plink_d", "203.0.113.7");
    expect(limited.status).toBe(429);
    expect((await limited.json()) as unknown).toMatchObject({ error: { code: "rate_limited" } });
    expect(found).toHaveLength(3);
    expect(openIpLimiter.keys).toContain("203.0.113.7");
    expect((await open("plink_e", "203.0.113.8")).status).toBe(404);
  });

  test("a per-link limit caps session creation whatever the IP", async () => {
    const { open, created, linkSessionLimiter, link } = setup({ linkSession: 3 });
    for (const ip of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) expect((await open(link.id, ip)).status).toBe(201);
    const limited = await open(link.id, "198.51.100.4");
    expect(limited.status).toBe(429);
    expect(created).toHaveLength(3);
    expect(linkSessionLimiter.keys).toEqual([link.id, link.id, link.id, link.id]);
  });

  test("the per-link limit is not spent by unknown links", async () => {
    const { open, linkSessionLimiter } = setup();
    expect((await open("plink_unknown", "198.51.100.1")).status).toBe(404);
    expect(linkSessionLimiter.keys).toEqual([]);
  });

  test("clients with no IP header share one 'unknown' bucket in the per-IP limit", async () => {
    const { open, openIpLimiter } = setup({ openIp: 1 });
    expect((await open("plink_x")).status).toBe(404);
    expect((await open("plink_y")).status).toBe(429);
    expect(openIpLimiter.keys).toEqual(["unknown", "unknown"]);
  });

  test("the existing per IP and link limit still applies", async () => {
    const { open, link, openLinkLimiter } = setup({ openLink: 2 });
    expect((await open(link.id, "203.0.113.7")).status).toBe(201);
    expect((await open(link.id, "203.0.113.7")).status).toBe(201);
    expect((await open(link.id, "203.0.113.7")).status).toBe(429);
    expect((await open(link.id, "203.0.113.8")).status).toBe(201);
    expect(openLinkLimiter.keys).toContain(`203.0.113.7:${link.id}`);
  });
});
