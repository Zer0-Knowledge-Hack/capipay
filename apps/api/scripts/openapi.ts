import { openApiText } from "../openapi/document";

// Writes `openapi.json` from the routes, their Zod schemas and `openapi/operations.ts`.
await Bun.write(new URL("../openapi.json", import.meta.url), openApiText());
