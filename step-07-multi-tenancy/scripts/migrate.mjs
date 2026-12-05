import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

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

// Split SQL on semicolons, but not inside single quotes, double quotes, line
// comments, block comments or dollar-quoted blocks ($$ ... $$). This is what
// lets a migration create a role inside a DO block.
function splitStatements(sql) {
  const statements = [];
  let current = "";
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      current += ch;
      if (ch === "\n") inLineComment = false;
      i += 1;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        i += 2;
        inBlockComment = false;
        continue;
      }
      i += 1;
      continue;
    }

    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }

    if (inSingle) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (ch === "-" && next === "-") {
      current += ch + next;
      i += 2;
      inLineComment = true;
      continue;
    }

    if (ch === "/" && next === "*") {
      current += ch + next;
      i += 2;
      inBlockComment = true;
      continue;
    }

    if (ch === "'") {
      current += ch;
      i += 1;
      inSingle = true;
      continue;
    }

    if (ch === '"') {
      current += ch;
      i += 1;
      inDouble = true;
      continue;
    }

    if (ch === "$") {
      const match = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(i));
      if (match) {
        dollarTag = match[0];
        current += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ";") {
      statements.push(current);
      current = "";
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  if (current.trim()) statements.push(current);

  return statements.filter(
    (statement) => statement.replace(/--[^\n]*/g, "").trim().length > 0,
  );
}

await loadDevVars();

const connectionString = process.env.MIGRATION_CONNECTION_STRING;
if (!connectionString) {
  throw new Error(
    "MIGRATION_CONNECTION_STRING is not set. Add the owner connection string to .dev.vars or export it before running db:migrate.",
  );
}

const client = new Client({ connectionString });

try {
  await client.connect();
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const appliedRows = await client.query(
    "SELECT filename FROM public.schema_migrations",
  );
  const applied = new Set(appliedRows.rows.map((row) => String(row.filename)));

  const files = (await readdir(MIGRATIONS_DIR))
    .filter((file) => file.endsWith(".sql"))
    .sort();

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`skip ${file}`);
      continue;
    }

    const text = await readFile(join(MIGRATIONS_DIR, file), "utf8");
    const statements = splitStatements(text);
    if (statements.length === 0) {
      console.log(`skip ${file} (empty)`);
      continue;
    }

    await client.query("BEGIN");
    try {
      for (const statement of statements) {
        await client.query(statement);
      }
      await client.query(
        "INSERT INTO public.schema_migrations (filename) VALUES ($1)",
        [file],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }

    console.log(`applied ${file}`);
  }

  console.log("Migrations complete.");
} finally {
  await client.end();
}
