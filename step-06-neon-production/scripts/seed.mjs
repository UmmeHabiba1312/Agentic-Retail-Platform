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

// Row-level security is on, and the connector role can only see one company at
// a time. Seed therefore runs as the connector role and uses two transactions:
// read the demo company, then write the target company.
const connectionString = process.env.CONNECTOR_CONNECTION_STRING;
if (!connectionString) {
  throw new Error(
    "CONNECTOR_CONNECTION_STRING is not set. Add the connector role's connection string to .dev.vars.",
  );
}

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
    columns: [
      "order_id",
      "line_number",
      "product_id",
      "quantity",
      "unit_price",
      "line_total",
    ],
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

const client = new Client({ connectionString });

async function withTenant(orgId, fn) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      orgId,
    ]);
    const result = await fn();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

try {
  await client.connect();

  const source = await withTenant(sourceOrgId, async () => {
    const data = { tables: {}, flat: [] };
    for (const table of tables) {
      const rows = await client.query(
        `SELECT ${table.columns.join(", ")} FROM ${table.name} WHERE org_id = $1`,
        [sourceOrgId],
      );
      data.tables[table.name] = rows.rows;
    }
    const flat = await client.query(
      `SELECT ${flatColumns.join(", ")} FROM staging.flat_sales WHERE org_id = $1`,
      [sourceOrgId],
    );
    data.flat = flat.rows;
    return data;
  });

  await withTenant(targetOrgId, async () => {
    // Delete children before parents so foreign keys stay valid.
    await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [
      targetOrgId,
    ]);
    for (const table of [...tables].reverse()) {
      await client.query(`DELETE FROM ${table.name} WHERE org_id = $1`, [
        targetOrgId,
      ]);
    }

    for (const table of tables) {
      for (const row of source.tables[table.name]) {
        const columns = table.columns;
        const placeholders = columns.map((_, index) => `$${index + 2}`);
        const updates = columns
          .filter((column) => !table.key.includes(column))
          .map((column) => `${column} = EXCLUDED.${column}`)
          .join(", ");
        await client.query(
          `INSERT INTO ${table.name} (org_id, ${columns.join(", ")})
           VALUES ($1, ${placeholders.join(", ")})
           ON CONFLICT (org_id, ${table.key.join(", ")})
           DO UPDATE SET ${updates}`,
          [targetOrgId, ...columns.map((column) => row[column])],
        );
      }
    }

    for (const row of source.flat) {
      const placeholders = flatColumns.map((_, index) => `$${index + 2}`);
      await client.query(
        `INSERT INTO staging.flat_sales (org_id, ${flatColumns.join(", ")})
         VALUES ($1, ${placeholders.join(", ")})`,
        [targetOrgId, ...flatColumns.map((column) => row[column])],
      );
    }
  });

  const counts = await withTenant(targetOrgId, async () => {
    const result = await client.query(
      `SELECT
         (SELECT count(*) FROM public.orders WHERE org_id = $1) AS orders,
         (SELECT count(*) FROM public.order_items WHERE org_id = $1) AS order_items,
         (SELECT count(*) FROM staging.flat_sales WHERE org_id = $1) AS flat_rows`,
      [targetOrgId],
    );
    return result.rows[0];
  });

  console.log(`Seeded company ${targetOrgId} from ${sourceOrgId}:`, counts);
} finally {
  await client.end();
}
