import { describe, expect, test } from "bun:test";
import { createRepository } from "../src/repository";
import { ADDRESS, useApi } from "./api";
import { hasDatabase } from "./db";

describe.skipIf(!hasDatabase)("payout destinations per network", () => {
  const { db, call, newAccount, newMerchant } = useApi();

  test("each network keeps its own destination, and the API still shows the Stellar one", async () => {
    const { account, api_key } = await newMerchant();
    const repo = createRepository(db.sql());
    const saved = await repo.setPayoutDestination(account.id, "eip155:84532", { address: "0xabc", memo: null });
    expect(saved?.payoutDestinations).toEqual({
      "stellar:testnet": { address: ADDRESS, memo: null },
      "eip155:84532": { address: "0xabc", memo: null },
    });
    expect((await call("GET", "/v1/account", api_key)).body.payout_address).toEqual({ address: ADDRESS, memo: null });
  });

  test("a destination on another network does not allow taking payments on Stellar", async () => {
    const { account, api_key } = await newAccount();
    await createRepository(db.sql()).setPayoutDestination(account.id, "eip155:84532", { address: "0xabc", memo: null });
    const res = await call("POST", "/v1/checkout_sessions", api_key, { amount: "1.00" });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("payout_address_required");
  });

  test("an unknown account gets no destination", async () => {
    expect(await createRepository(db.sql()).setPayoutDestination("acct_none", "stellar:testnet", { address: ADDRESS, memo: null })).toBeNull();
  });
});
