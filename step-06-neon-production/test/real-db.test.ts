// This test is opt-in: it calls the deployed tool handlers against the real
// dev branch, so it needs .dev.vars (or REAL_DB_CONNECTION_STRING) and the
// company id whose data lives in that branch. Run it with:
//
//   REAL_ORG_ID=<your-org-id> npm run test:real-db
//
// It creates one order, then deletes it again so the dev data is left as it was.
import { env, exports } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth";

type RealEnv = {
  REAL_DB_TESTS?: string;
  REAL_ORG_ID?: string;
  REAL_DB_CONNECTION_STRING?: string;
};

type RpcBody = {
  result?: any; // eslint-disable-line -- tool results vary by tool
  error?: { code: number; message: string };
};

const real = env as unknown as RealEnv;
const ORG = real.REAL_ORG_ID ?? "";
const ENABLED = real.REAL_DB_TESTS === "1" && ORG.length > 0;

const RESOURCE = "https://example.com/mcp";
const USER = "real-db-test-user";
const MEMBER = "real-db-test-member";

let token = "";

async function seedAuth(): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM "member" WHERE "id" = ?`).bind(MEMBER),
    env.DB.prepare(`DELETE FROM "organization" WHERE "id" = ?`).bind(ORG),
    env.DB.prepare(`DELETE FROM "user" WHERE "id" = ?`).bind(USER),
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(USER, "Real DB Test", "real-db-test@example.com", 1, now, now),
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
       VALUES (?, ?, ?, ?)`,
    ).bind(ORG, "Real DB Test", `real-db-test-${Date.now()}`, now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(MEMBER, ORG, USER, "owner", now),
  ]);
}

async function makeToken(): Promise<string> {
  const auth = createAuth(new Request(RESOURCE));
  const authContext = await auth.$context;
  const result = await auth.api.signJWT({
    body: {
      payload: {
        sub: USER,
        azp: "real-db-test",
        aud: RESOURCE,
        iss: authContext.baseURL,
        org_id: ORG,
        scope: "openid profile email",
        jti: crypto.randomUUID(),
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    },
  });
  return result.token;
}

async function readRpcBody(res: Response): Promise<RpcBody> {
  const text = await res.text();
  if (!text) return {};

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const dataLine = text
      .split("\n")
      .find((line) => line.startsWith("data:"));
    if (!dataLine) throw new Error(`No SSE data line in response: ${text}`);
    return JSON.parse(dataLine.slice("data:".length).trim());
  }

  try {
    return JSON.parse(text);
  } catch {
    return { error: { code: res.status, message: text } };
  }
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<RpcBody> {
  const res = await exports.default.fetch(RESOURCE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  return readRpcBody(res);
}

async function deleteOrder(orgId: string, orderId: string): Promise<void> {
  const connectionString = real.REAL_DB_CONNECTION_STRING;
  if (!connectionString) return;

  const client = new Client({ connectionString });
  client.on('error', (e) => console.error('pg client error:', e.message));
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query(
      "DELETE FROM public.order_items WHERE org_id = $1 AND order_id = $2",
      [orgId, orderId],
    );
    await client.query(
      "DELETE FROM public.orders WHERE org_id = $1 AND order_id = $2",
      [orgId, orderId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

describe.skipIf(!ENABLED)("real dev database as company A", () => {
  beforeAll(async () => {
    await seedAuth();
    token = await makeToken();
  });

  it("calls every MCP tool", async () => {
    let createdOrderId = "";

    try {
      const schema = await callTool("describe_schema", {});
      expect(schema.result?.isError).not.toBe(true);

      const monthly = await callTool("answer_business_question", {
        question: "monthly_revenue",
        limit: 5,
      });
      expect(monthly.result?.isError).not.toBe(true);

      const comparison = await callTool("compare_designs", {
        question: "monthly_revenue",
        limit: 5,
      });
      expect(comparison.result?.isError).not.toBe(true);

      const orders = await callTool("list_orders", { limit: 5 });
      expect(orders.result?.isError).not.toBe(true);

      const summary = await callTool("get_sales_summary", {
        group_by: "month",
        limit: 5,
      });
      expect(summary.result?.isError).not.toBe(true);

      const customers = await callTool("answer_business_question", {
        question: "customer_cities",
        limit: 1,
      });
      const products = await callTool("answer_business_question", {
        question: "top_products",
        limit: 1,
      });
      const customerId =
        customers.result?.structuredContent?.rows?.[0]?.customer_id;
      const productId =
        products.result?.structuredContent?.rows?.[0]?.product_id;
      expect(customerId, "the dev branch needs at least one customer").toBeTruthy();
      expect(productId, "the dev branch needs at least one product").toBeTruthy();

      const created = await callTool("create_order", {
        customer_id: customerId,
        order_date: "2025-06-15",
        items: [{ product_id: productId, quantity: 1 }],
      });
      expect(created.result?.isError).not.toBe(true);
      createdOrderId = created.result?.structuredContent?.order?.order_id;
      expect(createdOrderId).toBeTruthy();

      const members = await callTool("list_company_members", {});
      expect(members.result?.isError).not.toBe(true);
    } finally {
      if (createdOrderId) await deleteOrder(ORG, createdOrderId);
    }
  });
});
