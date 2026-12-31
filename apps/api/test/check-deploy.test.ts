import { describe, expect, test } from "bun:test";
import { checkHealth, checkWatcher } from "../scripts/check-deploy";

const sleep = async () => {};
/** Answers in order; the last one repeats. An error is thrown. */
const answers = <T>(...list: (T | Error)[]) => {
  let i = 0;
  return async (): Promise<T> => {
    const next = list[Math.min(i++, list.length - 1)]!;
    if (next instanceof Error) throw next;
    return next;
  };
};

describe("health", () => {
  const health = (...list: (Awaited<ReturnType<typeof fetch>> | Error)[]) => {
    const next = answers(...list);
    return checkHealth({
      url: "https://api.test",
      sleep,
      fetch: async (url) => (expect(url).toBe("https://api.test/health"), (await next()).clone()),
    });
  };

  test("passes once the API answers, even after an error", async () => {
    await health(new Error("offline"), new Response("bad gateway", { status: 502 }), Response.json({ ok: true }));
  });

  test("fails if it never answers that it is well", async () => {
    await expect(health(new Response("oops", { status: 500 }))).rejects.toThrow("/health");
    await expect(health(Response.json({ ok: false }))).rejects.toThrow("/health");
    await expect(health(new Response("<html>"))).rejects.toThrow("/health");
  });
});

describe("watcher", () => {
  const start = new Date("2026-12-29T10:00:00Z");
  const at = (seconds: number) => [{ network: "stellar:testnet", watermark: new Date(start.getTime() + seconds * 1000) }];

  test("passes when it reads past the time the old code may still run", async () => {
    await checkWatcher({ start, sleep, read: answers(at(-5), new Error("connection lost"), at(30), at(61)) });
  });

  test("fails if it stays behind, even if it read a little after the deployment", async () => {
    await expect(checkWatcher({ start, sleep, read: answers(at(30)) })).rejects.toThrow("stellar:testnet was read up to 2026-12-29T10:00:30.000Z");
  });

  test("fails if one network stays behind or nothing was ever read", async () => {
    const both = [...at(90), { network: "other", watermark: start }];
    await expect(checkWatcher({ start, sleep, read: answers(both) })).rejects.toThrow("other was read up to");
    await expect(checkWatcher({ start, sleep, read: answers([]) })).rejects.toThrow("no network");
  });
});
