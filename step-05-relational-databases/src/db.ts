import { neon } from "@neondatabase/serverless";
import { env } from "cloudflare:workers";

export type QueryRow = Record<string, unknown>;

type NeonEnv = Env & {
  NEON_CONNECTION_STRING?: string;
  TEST_SALES_QUERY_RESULTS?: Record<string, QueryRow[]>;
};

// Each call uses Neon's HTTP driver, so there is no connection to keep between
// Worker requests. Business data stays in Neon; D1 is still only for auth.
export async function query<T extends QueryRow = QueryRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const runtimeEnv = env as NeonEnv;

  // The Vitest Worker has no Neon credentials. This binding lets the tests
  // return reviewed result sets for the exact SQL the tools run.
  const testResults = runtimeEnv.TEST_SALES_QUERY_RESULTS;
  if (testResults?.[text]) {
    return testResults[text] as T[];
  }

  const connectionString = runtimeEnv.NEON_CONNECTION_STRING;
  if (!connectionString) {
    throw new Error(
      "NEON_CONNECTION_STRING is not set. Add it to .dev.vars or run `wrangler secret put NEON_CONNECTION_STRING`.",
    );
  }

  const rows = await neon(connectionString).query(text, params);
  return rows as T[];
}
