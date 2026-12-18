import { expect, test } from "bun:test";

// The domain is pure (hexagonal): frameworks, drivers and the chain live in adapters.
const ALLOWED = /^\.\.?\//;

test("src imports only its own modules", async () => {
  const offenders: string[] = [];
  for await (const file of new Bun.Glob("src/**/*.ts").scan({ cwd: `${import.meta.dir}/..` })) {
    const source = await Bun.file(`${import.meta.dir}/../${file}`).text();
    for (const [, specifier] of source.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
      if (specifier && !ALLOWED.test(specifier)) offenders.push(`${file}: ${specifier}`);
    }
  }
  expect(offenders).toEqual([]);
});
