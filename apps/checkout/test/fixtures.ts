import { buildPayUri, TESTNET_NETWORK_PASSPHRASE } from "@capipay/domain";
import type { PublicSession } from "../src/session";

export const NOW = Date.parse("2026-12-25T12:00:00Z");
export const LINK_ID = `plink_${"a".repeat(26)}`;
export const SESSION_ID = `cs_${"b".repeat(26)}`;

export const INSTRUCTIONS = {
  network: "testnet",
  destination: "GBJ4Q4WYM7PBHQACDF3AR7WFP75PNW63UGICMAUVWZULV6ACG6ZOHOYN",
  muxed_destination: "MBJ4Q4WYM7PBHQACDF3AR7WFP75PNW63UGICMAUVWZULV6ACG6ZOGZDGLEVGUQMBCWT3U",
  amount: "4.50",
  asset_code: "USDC",
  asset_issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  memo: "7234567890123456789",
  sep7_uri: buildPayUri({
    destination: "GBJ4Q4WYM7PBHQACDF3AR7WFP75PNW63UGICMAUVWZULV6ACG6ZOHOYN",
    amount: 45_000_000n,
    asset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
    memo: 7234567890123456789n,
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  }),
};

export const session = (over: Partial<PublicSession> = {}): PublicSession => ({
  id: SESSION_ID,
  status: "pending",
  amount: "4.50",
  paid_total: "0.00",
  currency: "USDC",
  expires_at: new Date(NOW + 600_000).toISOString(),
  instructions: INSTRUCTIONS,
  ...over,
});
