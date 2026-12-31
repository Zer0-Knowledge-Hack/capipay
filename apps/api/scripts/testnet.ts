// Testnet maintainer tooling. Secrets are written only to files outside the repository.
//   bun run testnet create-account --secret-file ~/.capipay/receiving.secret
//   bun run testnet pay --secret-file ~/.capipay/payer.secret --to G...|M... --amount 4.50 [--memo 123] [--xlm]
import { join } from "node:path";
import { parseArgs } from "node:util";
import { TESTNET_USDC } from "../src/networks";
import { createTestnetAccount, payUsdc } from "./testnet-tools";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const [command, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    "secret-file": { type: "string" },
    to: { type: "string" },
    amount: { type: "string" },
    memo: { type: "string" },
    xlm: { type: "boolean" },
  },
});
const secretFile = values["secret-file"];
if (!secretFile) throw new Error("--secret-file is required");

if (command === "create-account") {
  const publicKey = await createTestnetAccount(secretFile, REPO_ROOT, TESTNET_USDC);
  console.log(`Created ${publicKey} with a USDC trustline. Secret saved to ${secretFile} (0600).`);
} else if (command === "pay") {
  if (!values.to || !values.amount) throw new Error("--to and --amount are required");
  const hash = await payUsdc(secretFile, {
    to: values.to,
    amount: values.amount,
    memo: values.memo === undefined ? null : BigInt(values.memo),
    usdc: TESTNET_USDC,
    native: values.xlm ?? false,
  });
  console.log(`Paid ${values.amount} ${values.xlm ? "XLM" : "USDC"} to ${values.to}${values.memo ? ` with memo ${values.memo}` : ""}: ${hash}`);
} else {
  throw new Error("Usage: testnet create-account|pay --secret-file <path outside the repo> ...");
}
