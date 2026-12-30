import { expect } from "bun:test";
import { errorsOf, MEDIA_TYPES } from "../openapi/document";
import { OPERATIONS } from "../openapi/operations";

const routes = OPERATIONS.map((operation) => ({ operation, pattern: new RegExp(`^${operation.path.replace(/:\w+/g, "[^/]+")}$`) }));

/** The operation that answers a request. A fixed path wins over one with a parameter, as in the app. */
function operationOf(method: string, path: string) {
  const pathname = path.split("?")[0]!;
  const found = routes.filter(({ operation, pattern }) => operation.method === method.toLowerCase() && pattern.test(pathname));
  return (found.find(({ operation }) => operation.path === pathname) ?? found[0])?.operation;
}

/**
 * Fails when an answer is not the one that the OpenAPI document describes. The errors of a signed-in person are left
 * out: the document is for API keys, and a role can also be refused.
 */
export async function expectDescribed(method: string, path: string, headers: Record<string, string>, res: Response): Promise<void> {
  const operation = operationOf(method, path);
  if (!operation) return;
  if (res.ok) {
    expect(res.status, `status of ${method} ${path}`).toBe(operation.status);
    if (typeof operation.response === "string") {
      expect(MEDIA_TYPES[operation.response], `type of ${method} ${path}`).toContain(res.headers.get("content-type")?.split(";")[0] ?? "");
      return;
    }
    const parsed = operation.response.safeParse(await res.json());
    expect(parsed.error?.issues ?? [], `answer of ${method} ${path}`).toEqual([]);
  } else if (operation.access === "public" || headers.authorization !== undefined) {
    const { code } = ((await res.json()) as { error: { code: string } }).error;
    expect(errorsOf(operation)[res.status] ?? [], `errors ${res.status} of ${method} ${operation.path}`).toContain(code);
  }
}
