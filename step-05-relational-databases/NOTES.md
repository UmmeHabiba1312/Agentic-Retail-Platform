Live `/mcp` URL: https://learn-mcp-step-05.learn-mcp.workers.dev/mcp

# Step 05 - Relational Databases and Normal Forms with Neon

## What changed from step 04

- Copied the step-04 server into this folder and renamed the Worker to
  `learn-mcp-step-05`.
- Kept Better Auth and D1 for sign-in data only..
- Removed the `NOTES` KV binding and the note tools, resources and prompt.
- Added `@neondatabase/serverless` and `src/db.ts` for Neon queries.
- Added numbered SQL migrations in `db/migrations/` and a migration runner in
  `scripts/migrate.mjs`.
- Added `scripts/seed.mjs` to copy the demo company's sales data into the
  signed-in user's company.
- Added `describe_schema`, `answer_business_question` and `compare_designs`.
- Kept `list_company_members`.

## Database design

### The flat spreadsheet

`staging.flat_sales` is the messy import. It has one row per order line and
repeats the customer's name, email and city and the product's category and
price on every row. Two rows put more than one product in `product_names`, which
breaks first normal form.

The demo data has deliberate problems:

- Karachi Foods appears with both `Karachi` and `Karachi City`.
- Wireless Mouse appears with two sale prices, 28.00 and 29.00.
- The two multi-product rows cannot be filtered or grouped by a single product.
- The same customer and product facts are repeated across many rows.

### 1NF: one value per cell

The multi-product cells break 1NF because a cell holds a list. In the normalized
design each order line has exactly one product, in `order_items`. The staging
table stays as the "before" example for `compare_designs`.

### 2NF: every fact depends on the whole key

An order line's key is `(org_id, order_id, line_number)`. The customer's name,
email and city do not depend on a line; they depend on the customer. The
product's name, category and catalog price do not depend on a line either; they
depend on the product. So those facts move to `customers` and `products`.

### 3NF: no fact depends on another non-key column

A product's category name depends on `category_id`, not directly on the product
key. Moving categories into `categories` removes that transitive dependency.
A customer's name, email and city all describe the customer row itself.

### The copy kept on purpose

`order_items.unit_price` is copied from the product at the time of sale. This is
intentional denormalization: if the catalog price changes later, the old sale
must keep its original price. `catalog_price` stays on `products`, while the
sale price stays on each order line.

### Tenant keys

Every business row carries `org_id`, and every primary key includes it. Foreign
keys also include it, so an order cannot point at another company's customer and
an order line cannot point at another company's product.

## ER diagram

```mermaid
erDiagram
  CUSTOMERS ||--o{ ORDERS : places
  ORDERS ||--|{ ORDER_ITEMS : contains
  CATEGORIES ||--o{ PRODUCTS : groups
  PRODUCTS ||--o{ ORDER_ITEMS : sold_as

  CUSTOMERS {
    text org_id PK
    text customer_id PK
    text name
    text email
    text city
  }

  CATEGORIES {
    text org_id PK
    text category_id PK
    text name
  }

  PRODUCTS {
    text org_id PK
    text product_id PK
    text category_id FK
    text name
    numeric catalog_price
  }

  ORDERS {
    text org_id PK
    text order_id PK
    text customer_id FK
    date order_date
  }

  ORDER_ITEMS {
    text org_id PK
    text order_id PK
    int line_number PK
    text product_id FK
    int quantity
    numeric unit_price
    numeric line_total
  }
```

## Migrations

Files run in name order and each applied file is recorded in
`public.schema_migrations`:

1. `0001_staging_flat_sales.sql`
2. `0002_customers.sql`
3. `0003_categories_products.sql`
4. `0004_orders_order_items.sql`

Run them from this folder:

```bash
npm run db:migrate
```

The script reads `NEON_CONNECTION_STRING` from the environment or `.dev.vars`.
It does not run SQL typed by the model.

## Seeding your company

The migrations load the sample data into the demo company `demo-stockroom`. To
copy it into your own company, first sign in once so Better Auth creates your
personal company, then find its id:

```bash
npx wrangler d1 execute learn-mcp-auth-db --remote --command "SELECT id, name FROM organization;"
```

Then run:

```bash
npm run db:seed -- <your-organization-id>
```

The seed script copies rows for the target `org_id`; it does not copy another
company's data.

## Tools

### `describe_schema`

Reads `information_schema` and returns columns, primary keys, foreign keys and
unique constraints for the six business tables.

### `answer_business_question`

Accepts one of ten names and a limit. The model never supplies SQL. Each name
maps to reviewed, parameterized SQL scoped with `WHERE org_id = $1`:

- `monthly_revenue`
- `top_products`
- `best_customers`
- `category_mix`
- `average_order_value`
- `orders_per_month`
- `units_per_product`
- `customer_cities`
- `catalog_vs_sale_price`
- `recent_orders`

### `compare_designs`

Runs `monthly_revenue`, `top_products` or `best_customers` against both
`staging.flat_sales` and the normalized tables, then reports row-count
differences and anomalies such as multi-product cells, city variants and price
variants.

## Why the flat design causes anomalies

- **Update anomaly:** changing Karachi Foods' city means finding every flat row
  that repeats the old city. One missed row creates two versions of the truth.
- **Insert anomaly:** a new product or category cannot be added until there is an
  order line, because the flat table has no separate product table.
- **Delete anomaly:** deleting the last order for a customer also deletes the
  only copy of that customer's email and city.

Normalization gives each fact one home. The normalized queries return the same
business answer regardless of which row the model reads.

## Local verification

- `npm run typecheck` passes (`wrangler types && tsc`).
- `npm test` passes: 9 tests.
- `npx wrangler deploy --dry-run` should be run after setting the Neon secret.

The Vitest Worker has no Neon credentials. Tests use a `TEST_SALES_QUERY_RESULTS`
binding that returns reviewed result sets for the exact SQL the tools run; the
auth, tenant and admin-member tests still use the real D1 database.

The Neon migrations were run on the `step-05` branch and the seed script copied
the demo data into my company. The deployed Worker answers all five prompts in
Claude and ChatGPT.

## Deploying

1. Create a Neon project, then create a `step-05` branch and a `dev` branch from
   it.
2. Copy the dev branch connection string into `.dev.vars` as
   `NEON_CONNECTION_STRING`.
3. Run `npm run db:migrate` on the dev branch and try the tools locally.
4. Run the migrations on the `step-05` branch, then set the Worker secret:

   ```bash
   npx wrangler secret put NEON_CONNECTION_STRING
   ```

5. Deploy:

   ```bash
   npm run deploy
   ```

6. Seed your company with `npm run db:seed -- <orgId>`.
7. Put the live `/mcp` URL on the first line of this file.

## Testing in the clients

### claude.ai / Claude Desktop

1. Connect the deployed `/mcp` URL and sign in.
2. Ask: "Use `describe_schema` to explain the sales database and its keys."
3. Ask: "Use `answer_business_question` to show monthly revenue."
4. Ask: "Show my top products and best customers."
5. Ask: "Use `compare_designs` to explain why the old spreadsheet gave Karachi
   Foods two different cities."

### ChatGPT (custom MCP server / Plugins)

Repeat the same prompts and record the connector behaviour in `chatgpt.png`.

## Security review

- Business data stays in Neon; D1 is auth-only.
- Every tool reads the company from the verified token, never from tool input.
- Every business query is fixed SQL with `org_id = $1`.
- The model cannot send SQL to any tool.
- The Neon connection string is a Wrangler secret, never committed.
- Row-level security and Hyperdrive are the next step; this step relies on
  parameterized, tenant-scoped queries.

## Submission checklist

- [ ] Fork synced with the bootcamp repo
- [ ] All code is in `step-05-relational-databases/` and pushed
- [ ] No secrets committed (`.dev.vars.example` only, no Neon connection string)
- [ ] Worker deployed and `/mcp` works
- [ ] Migrations run cleanly on a fresh Neon branch
- [ ] This file has the 1NF, 2NF and 3NF walkthrough and ER diagram
- [ ] Works in claude.ai or Claude Desktop
- [ ] Works in ChatGPT
- [ ] `claude.png` and `chatgpt.png` show schema explanation and a business answer
- [ ] This file starts with the live `/mcp` URL
- [ ] Committed, tagged `step-05-done`, and pushed
- [ ] Submitted through the form
