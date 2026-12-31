import { feeOn, formatUsdc, parseUsdc } from "@capipay/domain";
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { z } from "zod";
import { TESTNET_USDC } from "../src/networks";
import { buildPaymentTx, HORIZON_TESTNET } from "./testnet-tools";

/** `bun run demo`: a throwaway buyer pays the deployed testnet API. Never imported by the Worker. */
const EXPLORER = "https://stellar.expert/explorer/testnet";
const FRIENDBOT = "https://friendbot.stellar.org";
const REQUEST_TIMEOUT_MS = 10_000;
const TRIES = 5;
/** A payment takes about 10 seconds to be detected, and a payout about 30 seconds. */
const DETECT_TIMEOUT_MS = 90_000;
const PAYOUT_TIMEOUT_MS = 180_000;
const POLL_MS = 3000;
/** Friendbot gives 10,000 test XLM. Paying more than this for a demo means that the offers make no sense. */
const MAX_XLM = parseUsdc("1000");

type Source = ConstructorParameters<typeof TransactionBuilder>[0];

const sessionSchema = z.object({
  id: z.string(),
  status: z.string(),
  amount: z.string(),
  paid_total: z.string(),
  instructions: z
    .object({
      network: z.string(),
      destination: z.string(),
      muxed_destination: z.string(),
      amount: z.string(),
      asset_code: z.string(),
      asset_issuer: z.string(),
    })
    .nullable(),
});
export type DemoSession = z.infer<typeof sessionSchema>;

export interface Payout {
  hash: string;
  to: string;
  amount: string;
}

/** Everything the demo does outside itself, replaceable in tests. */
export interface DemoIo {
  openSession(): Promise<DemoSession>;
  getSession(id: string): Promise<DemoSession>;
  wallet: {
    address: string;
    /** Gives the wallet this much test USDC. Returns the transaction hash. */
    prepare(amount: string): Promise<string>;
    pay(to: string, amount: string): Promise<{ hash: string; at: Date }>;
  };
  findPayout(p: { from: string; amount: string; since: Date }): Promise<Payout | null>;
  log(line: string): void;
  wait(ms: number): Promise<void>;
  now(): number;
}

export async function runDemo(io: DemoIo, { short }: { short: boolean }): Promise<void> {
  const session = await io.openSession();
  const pay = session.instructions;
  if (pay?.network !== "testnet" || pay.asset_code !== TESTNET_USDC.code || pay.asset_issuer !== TESTNET_USDC.issuer) {
    throw new Error("The session does not ask for testnet USDC: nothing was sent");
  }
  const total = parseUsdc(session.amount);
  const first = short ? (total * 2n) / 5n : total;
  const parts = first === total ? [total] : [first, total - first];

  io.log(`1. Opened checkout session ${session.id}: ${session.amount} USDC`);
  io.log(`   Its own address: ${pay.muxed_destination}`);
  io.log(`2. Preparing a new buyer with test money: ${io.wallet.address}`);
  io.log(`   ${EXPLORER}/tx/${await io.wallet.prepare(session.amount)}`);

  let sent = 0n;
  let last = new Date(0);
  let step = 3;
  for (const part of parts) {
    const { hash, at } = await io.wallet.pay(pay.muxed_destination, formatUsdc(part));
    sent += part;
    last = at;
    io.log(`${step++}. The buyer sent ${formatUsdc(part)} USDC`);
    io.log(`   ${EXPLORER}/tx/${hash}`);
    const start = io.now();
    const seen = await poll(io, DETECT_TIMEOUT_MS, async () => {
      const current = await io.getSession(session.id);
      return parseUsdc(current.paid_total) >= sent ? current : null;
    });
    if (!seen) throw new Error(`The payment was not detected in ${DETECT_TIMEOUT_MS / 1000} seconds: ${EXPLORER}/tx/${hash}`);
    io.log(`   CapiPay detected it: the session is ${seen.status} (${seconds(io, start)} s)`);
    if (seen.instructions) io.log(`   ${seen.instructions.amount} USDC is missing, and the same address still works`);
  }

  const net = formatUsdc(total - feeOn(total));
  const start = io.now();
  const payout = await poll(io, PAYOUT_TIMEOUT_MS, () => io.findPayout({ from: pay.destination, amount: net, since: last }));
  if (!payout) {
    throw new Error(
      `The session is paid, but no payout of ${net} USDC was seen in ${PAYOUT_TIMEOUT_MS / 1000} seconds: ${EXPLORER}/account/${pay.destination}`,
    );
  }
  io.log(`${step}. CapiPay sent ${payout.amount} USDC to the merchant ${payout.to}, 1% less (${seconds(io, start)} s)`);
  io.log(`   ${EXPLORER}/tx/${payout.hash}`);
  io.log("   This is the first payout of that amount after the payment. The public API does not link a payout to its session yet.");
}

const seconds = (io: DemoIo, start: number) => Math.round((io.now() - start) / 1000);

async function poll<T>(io: DemoIo, timeout: number, ask: () => Promise<T | null>): Promise<T | null> {
  for (const start = io.now(); ; await io.wait(POLL_MS)) {
    const answer = await ask();
    if (answer !== null || io.now() - start >= timeout) return answer;
  }
}

/** The trustline and the purchase in one transaction, so the wallet is ready or nothing happened. */
export function buildBuyUsdcTx(source: Source, p: { amount: bigint; sendMax: bigint; path: Asset[]; fee: string }): Transaction {
  const usdc = new Asset(TESTNET_USDC.code, TESTNET_USDC.issuer);
  const units = (amount: bigint) => {
    const [whole, fraction = ""] = formatUsdc(amount).split(".");
    return `${whole}.${fraction.padEnd(7, "0")}`;
  };
  const builder = new TransactionBuilder(source, { fee: p.fee, networkPassphrase: Networks.TESTNET });
  return builder
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: units(p.sendMax),
        destination: source.accountId(),
        destAsset: usdc,
        destAmount: units(p.amount),
        path: p.path,
      }),
    )
    .setTimeout(120)
    .build();
}

export const hashOf = (tx: Transaction) => Buffer.from(tx.hash()).toString("hex");

const operationSchema = z.object({
  type: z.string(),
  created_at: z.string(),
  transaction_hash: z.string(),
  from: z.string().optional(),
  to: z.string().optional(),
  asset_code: z.string().optional(),
  asset_issuer: z.string().optional(),
  amount: z.string().optional(),
});

/** The first payment of `amount` USDC from CapiPay's account since `since`, among Horizon operations in any order. */
export function pickPayout(operations: unknown[], p: { from: string; amount: string; since: Date }): Payout | null {
  const [first] = operations
    .map((operation) => operationSchema.parse(operation))
    .filter(
      (o) =>
        o.type === "payment" &&
        o.from === p.from &&
        o.asset_code === TESTNET_USDC.code &&
        o.asset_issuer === TESTNET_USDC.issuer &&
        o.amount !== undefined &&
        parseUsdc(o.amount) === parseUsdc(p.amount) &&
        new Date(o.created_at) >= p.since,
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  return first ? { hash: first.transaction_hash, to: first.to ?? "", amount: p.amount } : null;
}

/** Repeats what the network lost. An answer that refuses the request (4xx, except 408 and 429) is final. */
export async function retry<T>(run: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status ?? 0;
      const refused = status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (refused || attempt === TRIES) throw error;
      await wait(1000 * attempt);
    }
  }
}

/** The real demo: the deployed API, Horizon testnet and a wallet whose key only lives in memory. */
export function createDemoIo(options: { api: string; linkId: string }): DemoIo {
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const request = (url: string, method = "GET") =>
    retry(async () => {
      const response = await fetch(url, { method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) throw Object.assign(new Error(`${method} ${url} answered ${response.status}`), { response });
      return (await response.json()) as unknown;
    }, wait);
  const server = new Horizon.Server(HORIZON_TESTNET);
  const keypair = Keypair.random();
  const address = keypair.publicKey();
  const load = () => retry(() => server.loadAccount(address), wait);

  /** Sending the same signed transaction again is safe: it can only enter the ledger once. */
  async function submit(tx: Transaction): Promise<{ hash: string; at: Date }> {
    tx.sign(keypair);
    const hash = hashOf(tx);
    const failure = await retry(() => server.submitTransaction(tx), wait).then(
      () => null,
      (error: unknown) => error,
    );
    // The network decides, not the answer: a lost answer can hide a transaction that did enter the ledger.
    const landed = await retry(() => server.transactions().transaction(hash).call(), wait).catch(() => null);
    if (!landed?.successful) throw new Error(`The transaction did not enter the ledger: ${hash}`, { cause: failure });
    return { hash, at: new Date(landed.created_at) };
  }

  async function fee(): Promise<string> {
    return String((await retry(() => server.fetchBaseFee(), wait)) * 10);
  }

  return {
    openSession: async () => sessionSchema.parse(await request(`${options.api}/v1/public/payment_links/${options.linkId}/sessions`, "POST")),
    getSession: async (id) => sessionSchema.parse(await request(`${options.api}/v1/public/checkout_sessions/${id}`)),
    wallet: {
      address,
      async prepare(amount) {
        // If the answer was lost, a second request is refused because the account exists: loading it below decides.
        const funding = await request(`${FRIENDBOT}?addr=${address}`).catch((error: unknown) => error);
        const account = await load().catch(() => {
          throw new Error("Friendbot did not create the test account", { cause: funding });
        });
        const usdc = new Asset(TESTNET_USDC.code, TESTNET_USDC.issuer);
        const { records } = await retry(() => server.strictReceivePaths([Asset.native()], usdc, amount).call(), wait);
        const [best] = records.sort((a, b) => Number(parseUsdc(a.source_amount) - parseUsdc(b.source_amount)));
        const sendMax = best ? (parseUsdc(best.source_amount) * 11n) / 10n : MAX_XLM + 1n;
        if (!best || sendMax > MAX_XLM) {
          throw new Error("Nobody sells test USDC on the testnet exchange right now. Pay by hand with the steps of the README");
        }
        const path = best.path.map((a) => (a.asset_type === "native" ? Asset.native() : new Asset(a.asset_code, a.asset_issuer)));
        return (await submit(buildBuyUsdcTx(account, { amount: parseUsdc(amount), sendMax, path, fee: await fee() }))).hash;
      },
      pay: async (to, amount) =>
        submit(buildPaymentTx(await load(), { to, amount: parseUsdc(amount), memo: null, usdc: TESTNET_USDC, fee: await fee() })),
    },
    async findPayout(p) {
      const page = z
        .object({ _embedded: z.object({ records: z.array(z.unknown()) }) })
        .parse(await request(`${HORIZON_TESTNET}/accounts/${p.from}/payments?order=desc&limit=50`));
      return pickPayout(page._embedded.records, p);
    },
    log: (line) => console.log(line),
    wait,
    now: () => Date.now(),
  };
}
