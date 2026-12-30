// Checks the API after a deployment: DATABASE_URL=postgres://... bun run scripts/check-deploy.ts <API URL>
import postgres from "postgres";

export interface Progress {
  network: string;
  watermark: Date;
}

type Sleep = (ms: number) => Promise<void>;

const WAIT_MS = 5_000;
const HEALTH_ATTEMPTS = 12;
/** 5 minutes, or 10 if the database does not answer: the watcher records how far it read every 30 seconds, and the cron starts it again within a minute. */
const WATCHER_ATTEMPTS = 60;
/** The old code can run about 30 seconds more, so what is read before this proves nothing. */
const OLD_CODE_MS = 60_000;

/** Asks until `problem` finds none in the answer. An error counts as a problem, so a passing one does not fail the check. */
async function until<T>(attempts: number, sleep: Sleep, ask: () => Promise<T>, problem: (answer: T) => string | null): Promise<void> {
  let last: string | null = null;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(WAIT_MS);
    try {
      last = problem(await ask());
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (last === null) return;
  }
  throw new Error(last ?? "Not checked");
}

export function checkHealth({
  url,
  fetch,
  sleep,
}: {
  url: string;
  fetch: (url: string) => Promise<Pick<Response, "status" | "text">>;
  sleep: Sleep;
}): Promise<void> {
  const ask = async () => {
    const res = await fetch(`${url}/health`);
    return { status: res.status, body: await res.text() };
  };
  return until(HEALTH_ATTEMPTS, sleep, ask, ({ status, body }) =>
    status === 200 && body === '{"ok":true}' ? null : `${url}/health answers ${status}: ${body.slice(0, 200)}`,
  );
}

/** Fails unless every network is read past `start`, the time of the deployment, by more than the old code can run. */
export function checkWatcher({ start, read, sleep }: { start: Date; read: () => Promise<Progress[]>; sleep: Sleep }): Promise<void> {
  const goal = start.getTime() + OLD_CODE_MS;
  return until(WATCHER_ATTEMPTS, sleep, read, (networks) => {
    if (networks.length === 0) return "The watcher has read no network";
    const behind = networks.filter((n) => n.watermark.getTime() < goal);
    if (behind.length === 0) return null;
    return `The watcher is not reading: ${behind.map((n) => `${n.network} was read up to ${n.watermark.toISOString()}`).join(", ")}`;
  });
}

if (import.meta.main) {
  const start = new Date();
  const [url] = process.argv.slice(2);
  const databaseUrl = process.env.DATABASE_URL;
  if (!url || !databaseUrl) {
    console.error("Usage: DATABASE_URL=postgres://... bun run scripts/check-deploy.ts <API URL>");
    process.exit(1);
  }
  const sleep: Sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
  // A database that hangs must not hide the problem until the job runs out of time.
  const read = () =>
    Promise.race([
      sql<Progress[]>`select network, watermark from network_watermarks`,
      sleep(5_000).then((): never => {
        throw new Error("The database does not answer");
      }),
    ]);
  try {
    await checkHealth({ url, fetch: (address) => fetch(address, { signal: AbortSignal.timeout(10_000) }), sleep });
    console.log("The API answers");
    await checkWatcher({ start, sleep, read });
    console.log("The watcher is reading");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
