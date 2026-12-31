import { expect } from "bun:test";
import { buildApp } from "../src/composition";
import { expectDescribed } from "./openapi";
import { useTestDatabase } from "./db";
import type { GoogleKeys } from "../src/google";
import { fakeLimiter, RECEIVING } from "./fakes";
import { CLIENT_ID } from "./google-keys";

export const ADMIN = "a".repeat(40);
export const ADDRESS = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

export type Json = Record<string, any>;

interface ApiOptions {
  openLink?: number;
  checkout?: number;
  openIp?: number;
  linkSession?: number;
  apiKey?: number;
  signIn?: number;
  member?: number;
  googleClientId?: string | null;
  googleKeys?: GoogleKeys;
  pinSecret?: string | null;
}

/** The whole app, wired as in production, over a fresh test schema. */
export function useApi(limits: ApiOptions = {}) {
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
    signInLimiter: fakeLimiter(limits.signIn),
    memberLimiter: fakeLimiter(limits.member),
    photoLimiter: fakeLimiter(),
    googleClientId: limits.googleClientId === undefined ? CLIENT_ID : limits.googleClientId,
    pinSecret: limits.pinSecret === undefined ? "p".repeat(32) : limits.pinSecret,
    horizonUrl: "https://horizon.test",
    paymentWatcher: undefined,
  };
  const app = () => buildApp(config, db.sql(), limits.googleKeys);

  async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
    const all: Record<string, string> = { "content-type": "application/json", ...headers };
    if (token) all.authorization = `Bearer ${token}`;
    const init: RequestInit = { method, headers: all };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await app().request(path, init);
    await expectDescribed(method, path, all, res.clone() as Response);
    return { status: res.status, headers: res.headers, body: (await res.json()) as Json };
  }

  /** For a body or an answer that is not JSON. */
  const raw = async (method: string, path: string, headers: Record<string, string> = {}, body?: Uint8Array) => {
    const res = await app().request(path, { method, headers, ...(body && { body: body as Uint8Array<ArrayBuffer> }) });
    await expectDescribed(method, path, headers, res.clone() as Response);
    return res;
  };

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

  return { db, call, raw, newAccount, newMerchant, openLinkLimiter, openIpLimiter, linkSessionLimiter, checkoutLimiter, apiKeyLimiter };
}
