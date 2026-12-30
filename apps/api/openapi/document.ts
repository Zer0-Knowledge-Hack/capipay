import { z } from "zod";
import { OPERATIONS, RATE_LIMITS, type Operation } from "./operations";
import { errorResponse } from "./schemas";

type Json = Record<string, unknown>;

/** What a body or an answer that is not JSON contains. */
export const MEDIA_TYPES = { csv: ["text/csv"], photo: ["image/jpeg", "image/png", "image/webp"] };

/** Turns Zod schemas into JSON Schema. The ones with an `id` are kept in `components` and referenced. */
function schemaWriter() {
  const components: Json = {};
  const write = (schema: z.ZodType): Json => {
    // Inside an object, so that a schema with an `id` always becomes a reference.
    const written = z.toJSONSchema(z.object({ schema }), {
      io: "input",
      override: ({ jsonSchema }) => {
        // Clients must accept new fields, and a date says enough with its format.
        delete jsonSchema.additionalProperties;
        if (jsonSchema.format !== undefined) delete jsonSchema.pattern;
      },
    });
    const { properties, $defs } = JSON.parse(JSON.stringify(written).replaceAll("#/$defs/", "#/components/schemas/")) as {
      properties: { schema: Json };
      $defs?: Json;
    };
    Object.assign(components, $defs);
    return properties.schema;
  };
  return { components, write };
}

const limitText = (names: Operation["limits"]) =>
  names.map((name) => `${RATE_LIMITS[name].limit} requests a minute per ${RATE_LIMITS[name].per}`).join("; ");

/** The errors that say the same in every operation. */
const SHARED_ERRORS: Record<string, Json> = {
  401: { $ref: "#/components/responses/Unauthorized" },
  500: { $ref: "#/components/responses/InternalError" },
};

/** The status and codes of every error an operation can answer. */
export function errorsOf({ access, errors }: Operation): Record<number, readonly string[]> {
  return { ...(access === "api_key" && { 401: ["unauthorized"] }), ...errors, 429: ["rate_limited"], 500: ["internal_error"] };
}

const operationId = ({ method, path }: Operation) =>
  method + path.replace("/v1", "").replace(/[/_:]+(\w)/g, (_, letter: string) => letter.toUpperCase());

/** The OpenAPI 3.1 description of the merchant and public API. */
export function openApiDocument(): Json {
  const { components, write } = schemaWriter();
  const failure = write(errorResponse);
  const content = (types: string[], schema: Json) => Object.fromEntries(types.map((type) => [type, { schema }]));
  const contentOf = (what: Operation["response"]): Json =>
    typeof what === "string" ? content(MEDIA_TYPES[what], what === "csv" ? { type: "string" } : {}) : content(["application/json"], write(what));

  const describe = (operation: Operation): Json => {
    const { path, tag, summary, description, access, limits, query, body, idempotent, status, response } = operation;
    const properties = query ? (write(query) as { properties: Record<string, Json>; required?: string[] }) : { properties: {} };
    const parameters = [
      ...[...path.matchAll(/:(\w+)/g)].map(([, name]) => ({ name, in: "path", required: true, schema: { type: "string" } })),
      ...Object.entries(properties.properties).map(([name, schema]) => ({
        name,
        in: "query",
        required: properties.required?.includes(name) ?? false,
        schema,
      })),
      ...(idempotent ? [{ $ref: "#/components/parameters/IdempotencyKey" }] : []),
    ];
    const errors = Object.entries(errorsOf(operation)).map(([code, codes]) => [
      code,
      SHARED_ERRORS[code] ?? {
        description: code === "429" ? `\`rate_limited\`. The limit is ${limitText(limits)}.` : codes.map((c) => `\`${c}\``).join(", "),
        content: content(["application/json"], failure),
      },
    ]);
    return {
      operationId: operationId(operation),
      tags: [tag],
      summary,
      ...(description && { description }),
      security: access === "api_key" ? [{ apiKey: [] }] : [],
      ...(parameters.length > 0 && { parameters }),
      ...(body && { requestBody: { required: true, content: contentOf(body) } }),
      responses: { [status]: { description: "Done", content: contentOf(response) }, ...Object.fromEntries(errors) },
    };
  };

  const paths: Record<string, Json> = {};
  for (const operation of OPERATIONS) {
    const path = operation.path.replace(/:(\w+)/g, "{$1}");
    paths[path] = { ...paths[path], [operation.method]: describe(operation) };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "CapiPay API",
      version: "1",
      description: "Get paid in USDC on Stellar. It runs on testnet only: no real money moves. Guide: https://capipay.pages.dev/docs",
      license: { name: "Apache 2.0", identifier: "Apache-2.0" },
    },
    servers: [{ url: "https://capipay-testnet.pages.dev", description: "Testnet" }],
    tags: [...new Set(OPERATIONS.map((o) => o.tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", description: "An API key of your account: `cpk_test_…`. Keep it on your server." },
      },
      parameters: {
        IdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description: "1 to 255 printable ASCII characters. The same request with the same key is not done twice. For sessions it lasts 24 hours.",
          schema: { type: "string", minLength: 1, maxLength: 255 },
        },
      },
      responses: {
        Unauthorized: { description: "`unauthorized`. The key is missing or wrong.", content: content(["application/json"], failure) },
        InternalError: { description: "`internal_error`. Something failed in CapiPay.", content: content(["application/json"], failure) },
      },
      schemas: components,
    },
  };
}

/** The text of `openapi.json`, which the API serves. */
export const openApiText = (): string => `${JSON.stringify(openApiDocument(), null, 2)}\n`;
