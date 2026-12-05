// A small `pg` stand-in for the unit tests. It answers the exact SQL the tools
// run, records the tenant set by forTenant, and fails closed when a query tries
// to read another company's rows. The real database is exercised separately by
// test/real-db.test.ts when RUN_REAL_DB_TESTS=1.
import {
  ANOMALIES_SQL,
  DESCRIBE_COLUMNS_SQL,
  DESCRIBE_KEYS_SQL,
  FIND_CUSTOMER_SQL,
  FIND_PRODUCTS_SQL,
  FLAT_QUESTION_SQL,
  GET_ORDER_SQL,
  LIST_ORDERS_SQL,
  QUESTION_SPECS,
} from "../src/queries";

type Row = Record<string, unknown>;

type MockState = {
  connected: boolean;
  tenant: string | null;
};

const globalState = globalThis as typeof globalThis & {
  __pgMockState?: MockState;
};

function state(): MockState {
  globalState.__pgMockState ??= { connected: false, tenant: null };
  return globalState.__pgMockState;
}

export function resetMockDb(): void {
  globalState.__pgMockState = { connected: false, tenant: null };
}

const results: Record<string, Row[]> = {
  [DESCRIBE_COLUMNS_SQL]: [
    {
      table_schema: "public",
      table_name: "customers",
      ordinal_position: 1,
      column_name: "org_id",
      data_type: "text",
      is_nullable: "NO",
      column_default: null,
    },
  ],
  [DESCRIBE_KEYS_SQL]: [
    {
      table_schema: "public",
      table_name: "orders",
      constraint_name: "orders_customer_id_fkey",
      constraint_type: "FOREIGN KEY",
      column_name: "customer_id",
      foreign_table_schema: "public",
      foreign_table_name: "customers",
      foreign_column_name: "customer_id",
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
  [LIST_ORDERS_SQL]: [
    {
      order_id: "o-2025-01",
      order_date: "2025-01-12",
      customer: "Karachi Foods",
      line_items: 2,
      order_total: "96.00",
      seen_org: "test-org-a",
    },
  ],
  [FIND_CUSTOMER_SQL]: [
    { customer_id: "c-karachi-foods", name: "Karachi Foods" },
  ],
  [FIND_PRODUCTS_SQL]: [
    {
      product_id: "p-wireless-mouse",
      name: "Wireless Mouse",
      catalog_price: "29.99",
    },
  ],
  [GET_ORDER_SQL]: [
    {
      order_id: "o-test",
      order_date: "2025-06-01",
      customer: "Karachi Foods",
      line_items: 1,
      order_total: "29.99",
      seen_org: "test-org-a",
    },
  ],
};

export class Client {
  on() {}
  private tenant: string | null = null;
  constructor(_config?: { connectionString?: string }) {}

  async connect(): Promise<void> {
    state().connected = true;
  }

  async end(): Promise<void> {
    state().connected = false;
  }

  async query(text: string, params: unknown[] = []) {
    const sql = text.trim();
    const current = state();

    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) {
      return { rows: [] as Row[], rowCount: 0 };
    }

    if (sql === "SELECT set_config('app.tenant_id', $1, true)") {
      this.tenant = String(params[0] ?? "");
      return { rows: [] as Row[], rowCount: 0 };
    }

    if (!current.connected) {
      throw new Error("pg mock: query before connect()");
    }
    if (this.tenant === null) {
      throw new Error("pg mock: business query without a tenant");
    }

    const first = params[0];
    if (
      typeof first === "string" &&
      first.startsWith("test-org-") &&
      first !== this.tenant
    ) {
      // Stand in for row-level security: another company's rows are invisible.
      return { rows: [] as Row[], rowCount: 0 };
    }

    const rows = results[sql] ?? [];
    return { rows, rowCount: rows.length };
  }
}
