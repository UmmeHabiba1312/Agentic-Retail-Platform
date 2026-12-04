import { readFile } from "node:fs/promises";
import { neon } from "@neondatabase/serverless";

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

await loadDevVars();

const sourceOrgId = process.env.DEMO_ORG_ID || "demo-stockroom";
const targetOrgId = process.argv[2] || process.env.TARGET_ORG_ID || "";
if (!/^[A-Za-z0-9_-]{1,128}$/.test(targetOrgId)) {
  throw new Error(
    "Pass the target company id: npm run db:seed -- <orgId>. Find it in the organization table in D1.",
  );
}
if (targetOrgId === sourceOrgId) {
  throw new Error("The target company must be different from the demo company.");
}

const connectionString = process.env.NEON_CONNECTION_STRING;
if (!connectionString) {
  throw new Error(
    "NEON_CONNECTION_STRING is not set. Add it to .dev.vars or export it before running db:seed.",
  );
}

const sql = neon(connectionString);

const tables = [
  {
    name: "public.customers",
    columns: ["customer_id", "name", "email", "city"],
    key: ["customer_id"],
  },
  {
    name: "public.categories",
    columns: ["category_id", "name"],
    key: ["category_id"],
  },
  {
    name: "public.products",
    columns: ["product_id", "category_id", "name", "catalog_price"],
    key: ["product_id"],
  },
  {
    name: "public.orders",
    columns: ["order_id", "customer_id", "order_date"],
    key: ["order_id"],
  },
  {
    name: "public.order_items",
    columns: ["order_id", "line_number", "product_id", "quantity", "unit_price", "line_total"],
    key: ["order_id", "line_number"],
  },
];

const flatColumns = [
  "order_id",
  "order_date",
  "customer_name",
  "customer_email",
  "customer_city",
  "product_names",
  "category",
  "unit_price",
  "quantity",
  "line_total",
];

const queries = [
  sql.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [targetOrgId]),
];

for (const table of tables) {
  const columns = table.columns.join(", ");
  const key = table.key.join(", ");
  const updates = table.columns
    .filter((column) => !table.key.includes(column))
    .map((column) => `${column} = EXCLUDED.${column}`)
    .join(", ");

  queries.push(
    sql.query(
      `INSERT INTO ${table.name} (org_id, ${columns})
       SELECT $2, ${columns}
       FROM ${table.name}
       WHERE org_id = $1
       ON CONFLICT (org_id, ${key})
       DO UPDATE SET ${updates}`,
      [sourceOrgId, targetOrgId],
    ),
  );
}

const flatColumnList = flatColumns.join(", ");
queries.push(
  sql.query(
    `INSERT INTO staging.flat_sales (org_id, ${flatColumnList})
     SELECT $2, ${flatColumnList}
     FROM staging.flat_sales
     WHERE org_id = $1`,
    [sourceOrgId, targetOrgId],
  ),
);

await sql.transaction(queries);

const counts = await sql.query(
  `SELECT
     (SELECT count(*) FROM public.orders WHERE org_id = $1) AS orders,
     (SELECT count(*) FROM public.order_items WHERE org_id = $1) AS order_items,
     (SELECT count(*) FROM staging.flat_sales WHERE org_id = $1) AS flat_rows`,
  [targetOrgId],
);

console.log(
  `Seeded company ${targetOrgId} from ${sourceOrgId}:`,
  counts[0],
);
