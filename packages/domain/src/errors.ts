export type DomainErrorCode =
  | "invalid_address"
  | "invalid_amount"
  | "invalid_asset"
  | "invalid_cart"
  | "invalid_country"
  | "invalid_discount"
  | "invalid_memo"
  | "invalid_session_ttl"
  | "invalid_transition"
  | "invalid_webhook_url"
  | "webhook_endpoint_limit";

/** A rule of the domain was broken. Adapters map `code` to their own errors (e.g. HTTP 422). */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}
