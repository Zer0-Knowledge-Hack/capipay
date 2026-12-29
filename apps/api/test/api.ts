import { expect } from "bun:test";
import { buildApp } from "../src/composition";
import { useTestDatabase } from "./db";
import { fakeLimiter, RECEIVING } from "./fakes";

export const ADMIN = "a".repeat(40);
export const ADDRESS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

export type Json = Record<string, any>;

/** The whole app, wired as in production, over a fresh test schema. */
export function useApi(limits: { openLink?: number; checkout?: number; openIp?: number; linkSession?: number; apiKey?: number } = {}) {
  const db = useTestDatabase();
  const openLinkLimiter = fakeLimiter(limits.openLink);
  const checkoutLimiter = fakeLimiter(limits.checkout);
  const openIpLimiter = fakeLimiter(limits.openIp);
  const linkSessionLimiter = fakeLimiter(limits.linkSession);
  const apiKeyLimiter = fakeLimiter(limits.apiKey);
  const config = {
    databaseUrl: "unused",
    adminToken: ADMIN,
    receivingAccount: RECEIVING,
    openLinkLimiter,
    openIpLimiter,
    linkSessionLimiter,
    checkoutLimiter,
    apiKeyLimiter,
    horizonUrl: "https://horizon.test",
    paymentWatcher: undefined,
  };
  const app = () => buildApp(config, db.sql());

  async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
    const all: Record<string, string> = { "content-type": "application/json", ...headers };
    if (token) all.authorization = `Bearer ${token}`;
    const init: RequestInit = { method, headers: all };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await app().request(path, init);
    return { status: res.status, headers: res.headers, body: (await res.json()) as Json };
  }

  async function newAccount(name = "Cafe Lima") {
    const res = await call("POST", "/v1/accounts", ADMIN, { name });
    expect(res.status).toBe(201);
    return res.body as { account: Json; api_key: string };
  }

  /** An account ready to take payments: it has a payout address. */
  async function newMerchant() {
    const merchant = await newAccount();
    expect((await call("PUT", "/v1/account/payout_address", merchant.api_key, { address: ADDRESS })).status).toBe(200);
    return merchant;
  }

  return { db, call, newAccount, newMerchant, openLinkLimiter, openIpLimiter, linkSessionLimiter, checkoutLimiter, apiKeyLimiter };
}
