import { parseWebhookUrl } from "@capipay/domain";

/**
 * The public addresses of the deployed API and checkout: the Pages projects in `apps/<app>/gateway`. Their preview
 * addresses are subdomains of these. A webhook endpoint cannot be on any of them.
 */
export const OWN_HOSTS: readonly string[] = ["capipay-testnet.pages.dev", "capipay-checkout.pages.dev"];

/** The URL rules for a merchant's endpoint, used both when it is registered and before each delivery. */
export const parseMerchantWebhookUrl = (input: string): string => parseWebhookUrl(input, OWN_HOSTS);
