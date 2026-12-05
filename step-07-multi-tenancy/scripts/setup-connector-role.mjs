import { readFile } from "node:fs/promises";
import { Client } from "pg";

async function loadDevVars() {
  try {
    const text = await readFile(".dev.vars", "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const index = trimmed.indexOf("=");
      if (index === -1) continue;
      const key = trimmed.slice(0, index).trim();
      let value = trimmed.slice(index + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // .dev.vars is optional when the environment already has the secrets.
  }
}

await loadDevVars();

const connectionString = process.env.MIGRATION_CONNECTION_STRING;
if (!connectionString) {
  throw new Error(
    "MIGRATION_CONNECTION_STRING is not set. Add the owner connection string to .dev.vars.",
  );
}

const password = process.env.CONNECTOR_PASSWORD;
if (!password || password.length < 16) {
  throw new Error(
    "CONNECTOR_PASSWORD is not set or is shorter than 16 characters. Add a long random password to .dev.vars.",
  );
}

const client = new Client({ connectionString });

try {
  await client.connect();

  const role = await client.query(
    "SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector'",
  );
  if (role.rowCount === 0) {
    throw new Error(
      "The stockroom_connector role does not exist yet. Run `npm run db:migrate` first.",
    );
  }

  // quote_literal returns a safely quoted SQL string, so a password with quotes
  // or backslashes cannot break out of the ALTER ROLE statement.
  const quoted = await client.query("SELECT quote_literal($1) AS value", [
    password,
  ]);
  await client.query(
    `ALTER ROLE stockroom_connector WITH LOGIN PASSWORD ${quoted.rows[0].value}`,
  );

  console.log(
    "Connector role ready: stockroom_connector can log in. Use its connection string in Hyperdrive.",
  );
} finally {
  await client.end();
}
