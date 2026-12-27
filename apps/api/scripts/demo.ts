// The whole payment on Stellar testnet, against the deployed API. No keys, wallet or database needed.
//   bun run demo            pays the exact amount
//   bun run demo --short    pays less first, then the rest
import { parseArgs } from "node:util";
import { createDemoIo, runDemo } from "./demo-tools";

const { values } = parseArgs({ options: { short: { type: "boolean" } } });

try {
  console.log("CapiPay demo on Stellar testnet. No real money.\n");
  await runDemo(
    createDemoIo({
      api: process.env.CAPIPAY_API ?? "https://capipay-testnet.pages.dev",
      linkId: process.env.CAPIPAY_LINK ?? "plink_wastndwklmg3dohbnddees7hwa",
    }),
    { short: values.short ?? false },
  );
  console.log("\nDone.");
} catch (error) {
  console.error(`\nThe demo failed. ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
