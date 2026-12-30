import type { SessionStatus } from "@capipay/domain";
import type { Product } from "../../checkout/src/cart";

export type Role = "owner" | "manager" | "cashier";
export interface Member { id: string; name: string; email: string | null; role: Role; store_ids: string[]; has_pin: boolean }
export interface Profile { member: Member; account: { id: string; name: string } }
export interface Memo { type: "id" | "text"; value: string }
export interface Account {
  id: string;
  name: string;
  payout_address: { address: string; memo: Memo | null } | null;
  collected_this_month: string;
}
export interface Store { id: string; name: string; country: string | null; is_default: boolean; shop_enabled: boolean }
export interface Invitation { id: string; name: string; role: Role; store_ids: string[]; expires_at: string }
export interface Team { members: Member[]; invitations: Invitation[] }
export interface PaymentLink { id: string; store_id: string; name: string; amount: string; active: boolean }
export interface CatalogProduct {
  id: string;
  name: string;
  description: string;
  category: string | null;
  discount_percent: number;
  discount_ends_at: string | null;
  photo_id: string | null;
  variants: { id: string; name: string; price: string }[];
  stores: { store_id: string; variant_id: string; price: string | null; stock: number | null; available: boolean }[];
}
export interface ProductInput {
  name: string;
  description: string;
  category: string | null;
  discount_percent: number;
  discount_ends_at: string | null;
  variants: { id?: string; name: string; price: string }[];
}
export interface Sale { id: string; store_id: string; status: SessionStatus; amount: string; paid_total: string; expires_at: string }

/** `code` is the one of the API, or `offline` when there was no answer. */
export class ApiFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ApiFailure";
  }
}

const TIMEOUT_MS = 15_000;
const browserSend = (url: string, init: RequestInit) => fetch(url, init);

/** `onSignedOut` runs when the API no longer accepts the session. */
export function createApi(send: (url: string, init: RequestInit) => Promise<Response> = browserSend, onSignedOut = () => {}) {
  async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    let answer: unknown;
    try {
      const init: RequestInit = { method, cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(TIMEOUT_MS), headers };
      if (body instanceof Blob) init.body = body;
      else if (body !== undefined) Object.assign(init, { headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
      res = await send(`/v1/${path}`, init);
      answer = await res.json();
    } catch {
      throw new ApiFailure("offline");
    }
    if (!res.ok) {
      const code = (answer as { error?: { code?: string } } | null)?.error?.code ?? "internal_error";
      if (code === "unauthorized") onSignedOut();
      throw new ApiFailure(code);
    }
    return answer as T;
  }
  const list = async <T>(path: string) => (await request<{ data: T[] }>("GET", path)).data;

  return {
    me: () => request<Profile>("GET", "auth/me"),
    startGoogle: () => request<{ client_id: string; nonce: string }>("POST", "auth/google/start"),
    google: (credential: string, business?: string) =>
      request<Profile>("POST", "auth/google", { credential, ...(business !== undefined && { business_name: business }) }),
    device: async () => (await request<{ members: Pick<Member, "id" | "name" | "role">[] }>("GET", "auth/device")).members,
    unlock: (member_id: string, pin: string) => request<Profile>("POST", "auth/unlock", { member_id, pin }),
    invitation: (token: string) => request<{ account: { name: string }; name: string; role: Role }>("POST", "auth/invitation", { token }),
    accept: (token: string, pin: string) => request<Profile>("POST", "auth/invitation/accept", { token, pin }),
    setPin: (pin: string, current_pin?: string) => request("PUT", "auth/pin", { pin, ...(current_pin && { current_pin }) }),
    signOut: () => request("POST", "auth/sign_out"),
    forgetDevice: () => request("POST", "auth/device/forget"),
    account: () => request<Account>("GET", "account"),
    setPayout: (address: string, memo: Memo | null) => request<Account>("PUT", "account/payout_address", { address, memo }),
    stores: () => list<Store>("stores"),
    createStore: (name: string, country: string | null) => request<Store>("POST", "stores", { name, country }),
    updateStore: (id: string, changes: { name?: string; country?: string | null; shop_enabled?: boolean }) => request<Store>("PATCH", `stores/${id}`, changes),
    products: () => list<CatalogProduct>("products"),
    createProduct: (input: ProductInput) => request<CatalogProduct>("POST", "products", input),
    updateProduct: (id: string, input: ProductInput) => request<CatalogProduct>("PUT", `products/${id}`, input),
    archiveProduct: (id: string) => request("POST", `products/${id}/archive`),
    setPhoto: (id: string, photo: Blob) => request<{ photo_id: string }>("PUT", `products/${id}/photo`, photo),
    setInStore: (store: string, variant: string, changes: { price?: string | null; stock?: number | null; expected_stock?: number | null; available?: boolean }) =>
      request("PATCH", `stores/${store}/variants/${variant}`, changes),
    offers: (store: string) => list<Product>(`stores/${store}/offers`),
    team: () => request<Team>("GET", "members"),
    invite: (name: string, role: Role, store_ids: string[]) =>
      request<{ token: string }>("POST", "members/invitations", { name, role, store_ids }),
    cancelInvitation: (id: string) => request("DELETE", `members/invitations/${id}`),
    removeMember: (id: string) => request("POST", `members/${id}/remove`),
    resetAccess: (id: string) => request<{ token: string }>("POST", `members/${id}/reset_access`),
    links: () => list<PaymentLink>("payment_links"),
    createLink: (name: string, amount: string, store_id: string) => request<PaymentLink>("POST", "payment_links", { name, amount, store_id }),
    deactivateLink: (id: string) => request<PaymentLink>("POST", `payment_links/${id}/deactivate`),
    /** The same key always gives the same sale, so trying again never charges twice. */
    charge: (what: { amount: string } | { items: { variant_id: string; quantity: number }[] }, store_id: string, key: string) =>
      request<Sale>("POST", "checkout_sessions", { ...what, store_id }, { "idempotency-key": key }),
    sale: (id: string) => request<Sale>("GET", `checkout_sessions/${id}`),
  };
}

export const SIGNED_OUT = "capipay:signed-out";
export const api = createApi(browserSend, () => window.dispatchEvent(new Event(SIGNED_OUT)));
