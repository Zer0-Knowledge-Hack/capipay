import { expect, test } from "bun:test";
import { dirname, join, relative } from "node:path";

// The domain is pure (hexagonal): frameworks, drivers and the chain live in adapters.
const ALLOWED = /^\.\.?\//;

test("src imports only its own modules", async () => {
  const offenders: string[] = [];
  for await (const file of new Bun.Glob("src/**/*.ts").scan({ cwd: `${import.meta.dir}/..` })) {
    const source = await Bun.file(`${import.meta.dir}/../${file}`).text();
    // Static (`from "x"`), side-effect (`import "x"`), dynamic (`import("x")`) and `require("x")` imports.
    const specifiers = /\b(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g;
    for (const [, specifier] of source.matchAll(specifiers)) {
      // Relative imports must also stay inside src (no `../../apps/api`).
      const escapes = specifier && ALLOWED.test(specifier) && relative("src", join(dirname(file), specifier)).startsWith("..");
      if (specifier && (!ALLOWED.test(specifier) || escapes)) offenders.push(`${file}: ${specifier}`);
    }
  }
  expect(offenders).toEqual([]);
});
