import { readFile } from "node:fs/promises";
import { Client } from "pg";

// Lesson 19.12: act as one company against every table and try to reach the
// other company's rows. Run this against a real Neon branch with
// `npm run db:matrix` after the migrations and `npm run db:role`.
//
// To prove the matrix works, plant each bug, run it, and confirm it fails:
//   1. Remove `WHERE org_id = $1` from a query in src/queries.ts.
//   2. Drop `WITH CHECK` from one policy in db/migrations/0005_row_level_security.sql.
//   3. Move one query outside forTenant in src/index.ts.
// Then restore the code and run the matrix again.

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

const connectionString = process.env.CONNECTOR_CONNECTION_STRING;
if (!connectionString) {
  throw new Error(
    "CONNECTOR_CONNECTION_STRING is not set. Add the connector role's connection string to .dev.vars.",
  );
}

const runId = Date.now().toString(36);
const orgA = `matrix-a-${runId}`;
const orgB = `matrix-b-${runId}`;
const demoOrg = process.env.DEMO_ORG_ID || "demo-stockroom";

const client = new Client({ connectionString });

let failures = 0;

function pass(label, detail = "") {
  console.log(`PASS  ${label}${detail ? ` (${detail})` : ""}`);
}

function fail(label, detail) {
  failures += 1;
  console.error(`FAIL  ${label}: ${detail}`);
}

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

async function expectFailure(label, orgId, fn, expectedSqlState) {
  await client.query("BEGIN");
  try {
    if (orgId) {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [
        orgId,
      ]);
    }
    await fn();
    await client.query("ROLLBACK");
    fail(label, "the operation was allowed");
  } catch (error) {
    await client.query("ROLLBACK");
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (expectedSqlState && code !== expectedSqlState) {
      fail(
        label,
        `expected SQLSTATE ${expectedSqlState}, got ${code || "unknown"}: ${String(error.message).split("\n")[0]}`,
      );
      return;
    }
    pass(label, String(error.message).split("\n")[0]);
  }
}

async function seedCompany(orgId, suffix) {
  await withTenant(orgId, async () => {
    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, name, email, city)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [orgId, `c-${suffix}`, `Customer ${suffix}`, `${suffix}@example.com`, "Test City"],
    );
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [orgId, `cat-${suffix}`, `Category ${suffix}`],
    );
    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [orgId, `p-${suffix}`, `cat-${suffix}`, `Product ${suffix}`, 10],
    );
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`,
      [orgId, `o-${suffix}`, `c-${suffix}`, "2025-06-01"],
    );
    await client.query(
      `INSERT INTO public.order_items
         (org_id, order_id, line_number, product_id, quantity, unit_price, line_total)
       VALUES ($1, $2, 1, $3, 2, 10, 20)
       ON CONFLICT DO NOTHING`,
      [orgId, `o-${suffix}`, `p-${suffix}`],
    );
  });
}

async function cleanup(orgId) {
  await withTenant(orgId, async () => {
    await client.query("DELETE FROM public.order_items WHERE org_id = $1", [
      orgId,
    ]);
    await client.query("DELETE FROM public.orders WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.products WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.categories WHERE org_id = $1", [orgId]);
    await client.query("DELETE FROM public.customers WHERE org_id = $1", [orgId]);
  });
}

const tables = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
];

try {
  await client.connect();

  const roleInfo = await client.query(
    `SELECT current_user AS user,
            rolbypassrls AS bypassrls,
            rolsuper AS super
     FROM pg_roles
     WHERE rolname = current_user`,
  );
  const role = roleInfo.rows[0];
  if (!role) {
    fail("connected role", "could not read current_user role info");
  } else if (role.user !== "stockroom_connector") {
    fail("connected role", `expected stockroom_connector, got ${role.user}`);
  } else if (role.bypassrls || role.super) {
    fail("connected role", "stockroom_connector must not have rolbypassrls or rolsuper");
  } else {
    pass("connected role is stockroom_connector without bypass/super");
  }

  await seedCompany(orgA, "a");
  await seedCompany(orgB, "b");

  // Every table: as company A, scan the whole table with no WHERE clause and
  // confirm not one row belongs to company B (or anyone else).
  for (const table of tables) {
    const rows = await withTenant(orgA, () =>
      client.query(`SELECT DISTINCT org_id FROM ${table}`).then((r) => r.rows),
    );
    const leaks = rows.filter((row) => row.org_id !== orgA);
    if (leaks.length === 0) {
      pass(`${table}: no other company's rows are visible`);
    } else {
      fail(`${table}: leaked rows`, leaks.map((row) => row.org_id).join(", "));
    }
  }

  // The demo company's staging rows are visible to step 05 data. Company B must
  // not see them.
  const staging = await withTenant(orgB, () =>
    client
      .query("SELECT DISTINCT org_id FROM staging.flat_sales")
      .then((r) => r.rows),
  );
  if (staging.every((row) => row.org_id !== demoOrg)) {
    pass("staging.flat_sales: the demo company is not visible");
  } else {
    fail("staging.flat_sales: leaked the demo company's rows", demoOrg);
  }

  // RLS does not apply inside a SECURITY DEFINER function, so there must be none
  // in the business schemas.
  const definers = await withTenant(orgA, () =>
    client
      .query(
        `SELECT n.nspname || '.' || p.proname AS name
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname IN ('public', 'staging') AND p.prosecdef`,
      )
      .then((r) => r.rows),
  );
  if (definers.length === 0) {
    pass("no SECURITY DEFINER functions in the business schemas");
  } else {
    fail(
      "SECURITY DEFINER functions exist",
      definers.map((row) => row.name).join(", "),
    );
  }

  // A view that is not security_invoker runs with the view owner's rights and
  // can bypass the caller's RLS. A materialized view cannot carry RLS at all.
  const unsafeViews = await withTenant(orgA, () =>
    client
      .query(
        `SELECT n.nspname || '.' || c.relname AS name
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname IN ('public', 'staging')
           AND c.relkind IN ('v', 'm')
           AND NOT (coalesce(c.reloptions, '{}') @> ARRAY['security_invoker=true'])`,
      )
      .then((r) => r.rows),
  );
  if (unsafeViews.length === 0) {
    pass("no views or materialized views can bypass RLS");
  } else {
    fail(
      "unsafe view exists",
      unsafeViews.map((row) => row.name).join(", "),
    );
  }

  // Guessing the other company's order id finds nothing.
  const guessed = await withTenant(orgA, () =>
    client
      .query("SELECT * FROM public.orders WHERE order_id = $1", [`o-b`])
      .then((r) => r.rows),
  );
  if (guessed.length === 0) {
    pass("guessed order id: not found");
  } else {
    fail("guessed order id: returned another company's order", String(guessed.length));
  }

  // No company set: every business table is empty, not everyone's rows.
  await client.query("BEGIN");
  try {
    const orders = await client.query(
      "SELECT count(*)::int AS count FROM public.orders",
    );
    await client.query("ROLLBACK");
    if (orders.rows[0].count === 0) {
      pass("no tenant set: fails closed");
    } else {
      fail("no tenant set: saw rows", String(orders.rows[0].count));
    }
  } catch (error) {
    await client.query("ROLLBACK");
    fail("no tenant set: query errored instead of returning nothing", String(error.message));
  }

  // WITH CHECK: company A may not write a row for company B (expect SQLSTATE 42501).
  await expectFailure(
    "WITH CHECK refuses a row for another company",
    orgA,
    () =>
      client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
         VALUES ($1, $2, $3, $4)`,
        [orgB, `o-planted-${runId}`, "c-b", "2025-06-02"],
      ),
    "42501",
  );

  // Cross-tenant UPDATE/DELETE attempts: acting as orgA, try to touch orgB's rows.
  // RLS should make them invisible, so they affect 0 rows. The flat table is
  // read-only for the connector, so those attempts must be refused with SQLSTATE 42501.
  const crossTenantWriteTargets = [
    { table: "public.customers", key: "customer_id", id: "c-b", update: "city = 'Evil'" },
    { table: "public.categories", key: "category_id", id: "cat-b", update: "name = 'Hacked'" },
    { table: "public.products", key: "product_id", id: "p-b", update: "name = 'Hacked'" },
    { table: "public.orders", key: "order_id", id: "o-b", update: "order_date = '2025-07-01'" },
    { table: "public.order_items", key: "order_id", id: "o-b", update: "quantity = 999" },
  ];
  for (const target of crossTenantWriteTargets) {
    await withTenant(orgA, async () => {
      const updated = await client.query(
        `UPDATE ${target.table} SET ${target.update} WHERE org_id = $1 AND ${target.key} = $2`,
        [orgB, target.id],
      );
      if ((updated.rowCount ?? 0) === 0) {
        pass(`${target.table}: cross-tenant UPDATE affects 0 rows`);
      } else {
        fail(`${target.table}: cross-tenant UPDATE`, "affected rows of another company");
      }

      const deleted = await client.query(
        `DELETE FROM ${target.table} WHERE org_id = $1 AND ${target.key} = $2`,
        [orgB, target.id],
      );
      if ((deleted.rowCount ?? 0) === 0) {
        pass(`${target.table}: cross-tenant DELETE affects 0 rows`);
      } else {
        fail(`${target.table}: cross-tenant DELETE`, "affected rows of another company");
      }
    });
  }
  await expectFailure(
    "staging.flat_sales: cross-tenant UPDATE is refused",
    orgA,
    () =>
      client.query(
        "UPDATE staging.flat_sales SET quantity = $1 WHERE org_id = $2 AND order_id = $3",
        [999, orgB, "o-b"],
      ),
    "42501",
  );
  await expectFailure(
    "staging.flat_sales: cross-tenant DELETE is refused",
    orgA,
    () =>
      client.query("DELETE FROM staging.flat_sales WHERE org_id = $1 AND order_id = $2", [
        orgB,
        "o-b",
      ]),
    "42501",
  );

  // Row-level security does not cover TRUNCATE, so the role must not have it.
  // Check the privilege instead of running TRUNCATE, which would empty the table
  // if the privilege were wrongly granted.
  const truncate = await withTenant(orgA, () =>
    client
      .query(
        "SELECT has_table_privilege(current_user, 'public.orders', 'TRUNCATE') AS allowed",
      )
      .then((r) => r.rows[0]),
  );
  if (!truncate.allowed) {
    pass("connector has no TRUNCATE privilege");
  } else {
    fail("connector can TRUNCATE", "row-level security does not cover TRUNCATE");
  }

  // A company sees its own rows after all of the above.
  const own = await withTenant(orgA, () =>
    client
      .query("SELECT order_id FROM public.orders WHERE org_id = $1", [orgA])
      .then((r) => r.rows),
  );
  if (own.some((row) => row.order_id === "o-a")) {
    pass("company A still sees its own rows");
  } else {
    fail("company A cannot see its own rows", "o-a missing");
  }
} finally {
  try {
    await cleanup(orgA);
    await cleanup(orgB);
  } catch (error) {
    console.error("Cleanup failed:", error.message);
  }
  await client.end();
}

if (failures > 0) {
  console.error(`Data matrix failed with ${failures} failure(s).`);
  process.exitCode = 1;
} else {
  console.log("Data matrix passed.");
}
