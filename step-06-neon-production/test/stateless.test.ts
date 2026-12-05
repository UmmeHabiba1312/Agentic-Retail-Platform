import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth";
import { resetMockDb } from "./pg-mock";

type RpcBody = {
  result?: any; // eslint-disable-line -- tool results vary by tool
  error?: { code: number; message: string };
};

type RpcResponse = {
  status: number;
  headers: Headers;
  body: RpcBody;
};

type Principal = {
  userId: string;
  orgId: string;
  role: string;
};

const RESOURCE = "https://example.com/mcp";

const USER_A = "test-user-a";
const USER_B = "test-user-b";
const USER_C = "test-user-c";
const ORG_A = "test-org-a";
const ORG_B = "test-org-b";

let ownerAToken = "";
let memberAToken = "";
let ownerBToken = "";

async function makeToken(
  principal: Principal,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const auth = createAuth(new Request(RESOURCE));
  const authContext = await auth.$context;
  const result = await auth.api.signJWT({
    body: {
      payload: {
        sub: principal.userId,
        azp: "test-client",
        aud: RESOURCE,
        iss: authContext.baseURL,
        org_id: principal.orgId,
        scope: "openid profile email",
        jti: crypto.randomUUID(),
        exp: Math.floor(Date.now() / 1000) + 3600,
        ...overrides,
      },
    },
  });
  return result.token;
}

async function clearData(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM "member"`),
    env.DB.prepare(`DELETE FROM "session"`),
    env.DB.prepare(`DELETE FROM "account"`),
    env.DB.prepare(`DELETE FROM "organization"`),
    env.DB.prepare(`DELETE FROM "user"`),
  ]);
}

async function seedData(): Promise<void> {
  const now = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(USER_A, "Ayesha Owner", "ayesha@example.com", 1, now, now),
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(USER_B, "Bilal Member", "bilal@example.com", 1, now, now),
    env.DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(USER_C, "Chloe Owner", "chloe@example.com", 1, now, now),
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
       VALUES (?, ?, ?, ?)`,
    ).bind(ORG_A, "Karachi Foods", "karachi-foods", now),
    env.DB.prepare(
      `INSERT INTO "organization" ("id", "name", "slug", "createdAt")
       VALUES (?, ?, ?, ?)`,
    ).bind(ORG_B, "Lahore Supplies", "lahore-supplies", now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind("member-a-owner", ORG_A, USER_A, "owner", now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind("member-a-member", ORG_A, USER_B, "member", now),
    env.DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
       VALUES (?, ?, ?, ?, ?)`,
    ).bind("member-b-owner", ORG_B, USER_C, "owner", now),
  ]);
}

async function request(
  method: string,
  params: Record<string, unknown>,
  token?: string,
  id = 1,
): Promise<RpcResponse> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  const nameSource =
    method === "resources/read"
      ? params.uri
      : method === "tools/call" || method === "prompts/get"
        ? params.name
        : undefined;
  if (typeof nameSource === "string") headers["mcp-name"] = nameSource;
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await exports.default.fetch(RESOURCE, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  return { status: res.status, headers: res.headers, body: await readRpcBody(res) };
}

async function rpc(
  method: string,
  params: Record<string, unknown>,
  token = ownerAToken,
  id = 1,
): Promise<RpcBody> {
  return (await request(method, params, token, id)).body;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  token = ownerAToken,
  id = 1,
): Promise<RpcBody> {
  return rpc("tools/call", { name, arguments: args }, token, id);
}

async function readRpcBody(res: Response): Promise<RpcBody> {
  const text = await res.text();
  if (!text) return {};

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const dataLine = text
      .split("\n")
      .find((line) => line.startsWith("data:"));
    if (!dataLine) {
      throw new Error(`No SSE data line in response: ${text}`);
    }
    return JSON.parse(dataLine.slice("data:".length).trim());
  }

  try {
    return JSON.parse(text);
  } catch {
    return { error: { code: res.status, message: text } };
  }
}

describe("sales toolset", () => {
  beforeEach(async () => {
    resetMockDb();
    await clearData();
    await seedData();
    ownerAToken = await makeToken({
      userId: USER_A,
      orgId: ORG_A,
      role: "owner",
    });
    memberAToken = await makeToken({
      userId: USER_B,
      orgId: ORG_A,
      role: "member",
    });
    ownerBToken = await makeToken({
      userId: USER_C,
      orgId: ORG_B,
      role: "owner",
    });
  });

  it("rejects an unauthenticated MCP request", async () => {
    const res = await request("tools/list", {});
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("accepts a valid token from a current company member", async () => {
    const res = await request("tools/list", {}, ownerAToken);
    expect(res.status).toBe(200);
    expect(res.body.result?.tools).toBeDefined();
  });

  it("rejects a token for a company the user no longer belongs to", async () => {
    const token = await makeToken({
      userId: USER_A,
      orgId: "test-org-missing",
      role: "owner",
    });
    const res = await request("tools/list", {}, token);
    expect(res.status).toBe(403);
  });

  it("lists the sales tools and the admin member tool", async () => {
    const listed = await rpc("tools/list", {});
    const names = listed.result?.tools?.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "describe_schema",
        "answer_business_question",
        "compare_designs",
        "list_orders",
        "get_sales_summary",
        "create_order",
        "list_company_members",
      ]),
    );
  });

  it("lists orders as one small page with a cursor", async () => {
    const result = await callTool("list_orders", { limit: 10 });
    expect(result.error).toBeUndefined();
    expect(result.result?.structuredContent?.count).toBe(1);
    expect(result.result?.structuredContent?.orders?.[0]?.seen_org).toBe(ORG_A);
    expect(result.result?.structuredContent?.nextCursor).toBeNull();
  });

  it("summarizes sales by month", async () => {
    const result = await callTool("get_sales_summary", { group_by: "month" });
    expect(result.error).toBeUndefined();
    expect(result.result?.structuredContent?.count).toBe(1);
    expect(result.result?.structuredContent?.rows?.[0]?.seen_org).toBe(ORG_A);
  });

  it("creates an order with validated lines", async () => {
    const result = await callTool("create_order", {
      customer_id: "c-karachi-foods",
      order_date: "2025-06-01",
      items: [{ product_id: "p-wireless-mouse", quantity: 2 }],
    });
    expect(result.error).toBeUndefined();
    expect(result.result?.structuredContent?.order?.seen_org).toBe(ORG_A);
  });

  it("rejects an order with the same product twice", async () => {
    const result = await callTool("create_order", {
      customer_id: "c-karachi-foods",
      items: [
        { product_id: "p-wireless-mouse", quantity: 2 },
        { product_id: "p-wireless-mouse", quantity: 1 },
      ],
    });
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content?.[0]?.text).toContain(
      "Each product may appear once",
    );
  });

  it("rejects an order date before the schema allows", async () => {
    const result = await callTool("create_order", {
      customer_id: "c-karachi-foods",
      order_date: "2024-12-31",
      items: [{ product_id: "p-wireless-mouse", quantity: 1 }],
    });
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content?.[0]?.text).toContain("2025-01-01");
  });

  it("describes the schema with columns and keys", async () => {
    const result = await callTool("describe_schema", {});
    expect(result.error).toBeUndefined();
    expect(result.result?.structuredContent?.columns?.[0]?.table_name).toBe(
      "customers",
    );
    expect(result.result?.structuredContent?.keys?.[0]?.constraint_type).toBe(
      "FOREIGN KEY",
    );
  });

  it("answers a named business question in the caller's company", async () => {
    const result = await callTool("answer_business_question", {
      question: "monthly_revenue",
    });
    expect(result.error).toBeUndefined();
    expect(result.result?.structuredContent?.count).toBe(1);
    expect(result.result?.structuredContent?.rows?.[0]?.seen_org).toBe(ORG_A);
  });

  it("compares the flat and normalized designs and explains differences", async () => {
    const result = await callTool("compare_designs", {
      question: "monthly_revenue",
    });
    expect(result.error).toBeUndefined();
    expect(result.result?.structuredContent?.flat?.[0]?.seen_org).toBe(ORG_A);
    expect(result.result?.structuredContent?.normalized?.[0]?.seen_org).toBe(
      ORG_A,
    );
    expect(result.result?.structuredContent?.differences?.join(" ")).toContain(
      "more than one product",
    );
  });

  it("rejects an unknown business question before running SQL", async () => {
    const result = await callTool("answer_business_question", {
      question: "drop_everything",
    });
    expect(result.result?.isError).toBe(true);
  });

  it("only lets owners and admins list company members", async () => {
    const memberResult = await callTool("list_company_members", {}, memberAToken);
    expect(memberResult.result?.isError).toBe(true);
    expect(memberResult.result?.content?.[0]?.text).toContain(
      "Only company owners and admins",
    );

    const ownerResult = await callTool("list_company_members", {});
    expect(ownerResult.result?.isError).toBeUndefined();
    expect(ownerResult.result?.structuredContent?.count).toBe(2);
    expect(
      ownerResult.result?.structuredContent?.members?.map(
        (member: { userId: string }) => member.userId,
      ),
    ).toEqual(expect.arrayContaining([USER_A, USER_B]));

    const otherCompanyResult = await callTool(
      "list_company_members",
      {},
      ownerBToken,
    );
    expect(otherCompanyResult.result?.structuredContent?.count).toBe(1);
    expect(
      otherCompanyResult.result?.structuredContent?.members?.[0]?.userId,
    ).toBe(USER_C);
  });
});
