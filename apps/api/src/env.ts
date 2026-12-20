import { z } from "zod";

/** Bindings the Worker receives. Every one is documented in `.dev.vars.example`. */
export interface Bindings {
  DATABASE_URL?: string;
  ADMIN_TOKEN?: string;
  HYPERDRIVE?: { connectionString: string };
}

export interface Config {
  databaseUrl: string;
  /** Null when admin access is disabled: missing or shorter than 32 characters. Admin requests then fail. */
  adminToken: string | null;
}

const MIN_ADMIN_TOKEN_LENGTH = 32;
const postgresUrl = z.string().regex(/^postgres(ql)?:\/\/\S+$/);

export function parseEnv(bindings: Bindings): Config {
  const url = postgresUrl.safeParse(bindings.HYPERDRIVE?.connectionString ?? bindings.DATABASE_URL);
  if (!url.success) throw new Error("A Postgres database URL is required (HYPERDRIVE binding or DATABASE_URL)");
  const token = bindings.ADMIN_TOKEN;
  const adminToken = token !== undefined && token.length >= MIN_ADMIN_TOKEN_LENGTH ? token : null;
  if (adminToken === null) {
    console.warn(`ADMIN_TOKEN is missing or shorter than ${MIN_ADMIN_TOKEN_LENGTH} characters: admin requests will be rejected`);
  }
  return { databaseUrl: url.data, adminToken };
}
