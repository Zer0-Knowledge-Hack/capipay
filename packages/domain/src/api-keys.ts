import { DomainError } from "./errors";

/**
 * What an API key may do. `payments` is for a merchant's server: it takes payments, and also manages
 * stores, products and the brand, and reads sales and payouts. Only `owner` also changes where
 * the money goes, the API keys and the webhook endpoints.
 */
export const API_KEY_SCOPES = ["owner", "payments"] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Decided in #102. */
export const MAX_ACTIVE_API_KEYS = 10;

/** Throws when an account that already has `active` keys cannot add another. */
export function assertApiKeyRoom(active: number): void {
  if (active >= MAX_ACTIVE_API_KEYS) {
    throw new DomainError("api_key_limit", `An account can have at most ${MAX_ACTIVE_API_KEYS} active API keys`);
  }
}

/** Throws when revoking an active key would leave the account without an owner key, and so without control of itself. */
export function assertApiKeyRevocable(scope: ApiKeyScope, activeOwners: number): void {
  if (scope === "owner" && activeOwners <= 1) {
    throw new DomainError("last_owner_key", "Create another owner key before revoking the last one");
  }
}
