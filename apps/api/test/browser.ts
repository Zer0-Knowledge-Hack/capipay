import { expect } from "bun:test";
import type { Json, useApi } from "./api";
import type { fakeGoogle } from "./google-keys";

/** A browser on our own page: it keeps its cookies, like the one on a store's counter. */
export function browser(api: ReturnType<typeof useApi>, google: Awaited<ReturnType<typeof fakeGoogle>>) {
  const cookies = new Map<string, string>();

  async function call(method: string, path: string, body?: unknown) {
    const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const res = await api.call(method, path, undefined, body, { "sec-fetch-site": "same-origin", ...(cookie && { cookie }) });
    for (const text of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(text)!;
      if (text.includes("Max-Age=0")) cookies.delete(name!);
      else cookies.set(name!, value!);
    }
    return res;
  }

  async function google_(claims: Json, business?: string) {
    const start = await call("POST", "/v1/auth/google/start");
    const credential = await google.credential({ nonce: start.body.nonce, ...claims });
    return call("POST", "/v1/auth/google", { credential, business_name: business });
  }

  /** A new business with one store. */
  async function owner(sub: string) {
    const res = await google_({ sub }, "Cafe Lima");
    expect(res.status).toBe(201);
    const store = await call("POST", "/v1/stores", { name: "Centro" });
    expect(store.status).toBe(201);
    return { member: res.body.member as Json, storeId: store.body.id as string };
  }

  return { call, signIn: google_, owner, cookies };
}
