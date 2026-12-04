import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { neon } from "@neondatabase/serverless";

const MIGRATIONS_DIR = join("db", "migrations");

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
    // .dev.vars is optional when the environment already has the secret.
  }
}

function statementsFrom(sqlText) {
  return sqlText
    .split(";")
    .map((statement) =>
      statement
        .split(/\r?\n/)
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

await loadDevVars();

const connectionString = process.env.NEON_CONNECTION_STRING;
if (!connectionString) {
  throw new Error(
    "NEON_CONNECTION_STRING is not set. Add it to .dev.vars or export it before running db:migrate.",
  );
}

const sql = neon(connectionString);

await sql.query(`
  CREATE TABLE IF NOT EXISTS public.schema_migrations (
    filename text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`);

const appliedRows = await sql.query(
  "SELECT filename FROM public.schema_migrations",
);
const applied = new Set(appliedRows.map((row) => String(row.filename)));

const files = (await readdir(MIGRATIONS_DIR))
  .filter((file) => file.endsWith(".sql"))
  .sort();

for (const file of files) {
  if (applied.has(file)) {
    console.log(`skip ${file}`);
    continue;
  }

  const text = await readFile(join(MIGRATIONS_DIR, file), "utf8");
  const statements = statementsFrom(text);
  if (statements.length === 0) {
    console.log(`skip ${file} (empty)`);
    continue;
  }

  const queries = statements.map((statement) => sql.query(statement));
  queries.push(
    sql.query("INSERT INTO public.schema_migrations (filename) VALUES ($1)", [
      file,
    ]),
  );

  await sql.transaction(queries);
  console.log(`applied ${file}`);
}

console.log("Migrations complete.");
