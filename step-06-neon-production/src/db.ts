import { Client } from "pg";
import { env } from "cloudflare:workers";

export type QueryRow = Record<string, unknown>;

// A tiny interface so tools can run the same code against a real Postgres
// connection.
export type TenantQuery = {
  query<T extends QueryRow = QueryRow>(
    text: string,
    params?: unknown[],
  ): Promise<T[]>;
};

function connectionString(): string {
  const hyperdrive = (env as Env).HYPERDRIVE;
  if (!hyperdrive?.connectionString) {
    throw new Error(
      "The HYPERDRIVE binding is not configured. Create a Hyperdrive config for your Neon branch and bind it as HYPERDRIVE in wrangler.jsonc.",
    );
  }
  return hyperdrive.connectionString;
}

// pg-cloudflare can emit a late 'error' after end() (node-postgres #3805).
// Query failures still reject their own promise; this only handles the event.
function createClient(): Client {
  const client = new Client({ connectionString: connectionString() });
  client.on("error", (error) => console.error("pg client error:", error.message));
  return client;
}
function queryable(client: Client): TenantQuery {
  return {
    async query<T extends QueryRow = QueryRow>(text: string, params: unknown[] = []) {
      const result = await client.query(text, params);
      return result.rows as T[];
    },
  };
}

// System lookups that do not touch company rows can use this connection
// directly. Business data must go through forTenant below.
export async function query<T extends QueryRow = QueryRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = createClient();
  await client.connect();
  try {
    return await queryable(client).query<T>(text, params);
  } finally {
    await client.end();
  }
}

// Open one transaction, set the company for that transaction only, run the
// tool's queries, and commit. `set_config(..., true)` makes the setting local,
// so a pooled connection never carries one company's id into the next request.
export async function forTenant<T>(
  orgId: string,
  fn: (q: TenantQuery) => Promise<T>,
): Promise<T> {
  if (!orgId) {
    throw new Error("A tenant id is required before touching business data.");
  }

  const client = createClient();
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(queryable(client));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection may already be gone; the original error is the useful one.
    }
    throw error;
  } finally {
    await client.end();
  }
}
