import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import {
  ANOMALIES_SQL,
  DESCRIBE_COLUMNS_SQL,
  DESCRIBE_KEYS_SQL,
  FLAT_QUESTION_SQL,
  QUESTION_SPECS,
} from "./src/queries.ts";

const testQueryResults = {
  [DESCRIBE_COLUMNS_SQL]: [
    {
      table_schema: "public",
      table_name: "customers",
      column_name: "org_id",
      data_type: "text",
    },
  ],
  [DESCRIBE_KEYS_SQL]: [
    {
      table_schema: "public",
      table_name: "orders",
      constraint_type: "FOREIGN KEY",
      column_name: "customer_id",
    },
  ],
  [QUESTION_SPECS.monthly_revenue.sql]: [
    { month: "2025-01", orders: 1, revenue: "96.00", seen_org: "test-org-a" },
  ],
  [FLAT_QUESTION_SQL.monthly_revenue]: [
    { month: "2025-01", revenue: "96.00", orders: 1, seen_org: "test-org-a" },
  ],
  [ANOMALIES_SQL]: [
    {
      flat_multi_product_cells: 2,
      flat_city_variants: 2,
      normalized_city_variants: 1,
      flat_price_variants: 2,
      normalized_price_variants: 1,
      flat_line_rows: 12,
      normalized_line_rows: 14,
    },
  ],
};

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            BETTER_AUTH_SECRET: "test-secret-for-vitest-only-0123456789abcdef",
            TEST_MIGRATIONS: migrations,
            TEST_SALES_QUERY_RESULTS: testQueryResults,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
    },
  };
});
