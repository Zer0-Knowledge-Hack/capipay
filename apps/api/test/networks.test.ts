import { expect, test } from "bun:test";
import { muxedAddress } from "../src/networks";

test("the muxed address holds the account and the session's memo", () => {
  // The address of a real testnet payment from a mobile wallet: 1444b0bd07b8669d26e24e9a0274c8c3a1abcdd52c719ac8081c5085f8ef0182.
  expect(muxedAddress("GDB2WKAOAP4CZPWTOCBRIRKWBMGFQJ4NC42UGNGHTPHUIJ67TBBNKZNH", 3354141685340590159n)).toBe(
    "MDB2WKAOAP4CZPWTOCBRIRKWBMGFQJ4NC42UGNGHTPHUIJ67TBBNKLUMJYLYCDSQJ5CNW",
  );
});
