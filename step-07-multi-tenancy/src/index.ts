import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { env } from "cloudflare:workers";
import { z } from "zod/v4";
import { createAuth, type Auth } from "./auth";
import { forTenant, type QueryRow } from "./db";
import {
  ANOMALIES_SQL,
  COMPARISON_QUESTIONS,
  DESCRIBE_COLUMNS_SQL,
  DESCRIBE_KEYS_SQL,
  FIND_CUSTOMER_SQL,
  FIND_PRODUCTS_SQL,
  FLAT_QUESTION_SQL,
  GET_ORDER_SQL,
  INSERT_ORDER_ITEMS_SQL,
  INSERT_ORDER_SQL,
  LIST_ORDERS_SQL,
  QUESTION_SPECS,
  QUESTIONS,
  SUMMARY_QUESTIONS,
  type BusinessQuestion,
  type ComparisonQuestion,
  type SummaryGroupBy,
} from "./queries";

// The verified access token gives us these three values. No tool ever takes a
// company or user id as input.
type Principal = {
  userId: string;
  orgId: string;
  role: string;
};

const rowSchema = z.record(z.string(), z.unknown());

function formatRows(rows: QueryRow[]): string {
  if (rows.length === 0) return "No rows.";
  return JSON.stringify(rows, null, 2);
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

// A safe error message the model may see. Database errors are never returned to
// the model, because they can mention another company's rows or table names.
class ToolError extends Error {}

const NOT_FOUND = "Not found.";

function encodeCursor(row: QueryRow): string {
  const raw = `${String(row.order_date)}|${String(row.order_id)}`;
  return btoa(raw)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decodeCursor(cursor: string): { date: string; id: string } {
  const padded =
    cursor.replaceAll("-", "+").replaceAll("_", "/") +
    "=".repeat((4 - (cursor.length % 4)) % 4);
  const [date, id] = atob(padded).split("|");
  if (!date || !id) {
    throw new ToolError("Invalid cursor. Start again without a cursor.");
  }
  return { date, id };
}

// Never return a raw database error: it can name tables or rows that belong to
// another company. Log a short reason and return a safe message.
function toolFailure(tool: string, error: unknown) {
  if (error instanceof ToolError) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: error.message }],
    };
  }
  console.error(
    `${tool} failed: ${error instanceof Error ? error.message : "unknown error"}`,
  );
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: "The request could not be completed. Please try again.",
      },
    ],
  };
}

// Build a fresh MCP server for each request. The principal comes from the
// verified token through the handler context, so concurrent callers never share
// a tenant or a user.
function createServer(ctx: {
  authInfo?: { extra?: Record<string, unknown> };
}) {
  const extra = ctx.authInfo?.extra;
  const principal: Principal = {
    userId: typeof extra?.userId === "string" ? extra.userId : "",
    orgId: typeof extra?.orgId === "string" ? extra.orgId : "",
    role: typeof extra?.role === "string" ? extra.role : "member",
  };

  if (!principal.userId || !principal.orgId) {
    throw new Error("The MCP request is missing a verified tenant principal.");
  }

  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "1.0.0",
  });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe sales schema",
      description:
        "Explain the sales database design: tables, columns, primary keys, foreign keys and unique constraints. Use this when the user asks how the data is structured or why the schema is normalized.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        columns: z.array(rowSchema),
        keys: z.array(rowSchema),
      }),
      annotations: {
        title: "Describe sales schema",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const { columns, keys } = await forTenant(principal.orgId, async (q) => {
        const [columns, keys] = await Promise.all([
          q.query(DESCRIBE_COLUMNS_SQL),
          q.query(DESCRIBE_KEYS_SQL),
        ]);
        return { columns, keys };
      });

      return {
        content: [
          {
            type: "text",
            text: `Sales schema columns:\n${formatRows(columns)}\n\nKeys and constraints:\n${formatRows(keys)}`,
          },
        ],
        structuredContent: { columns, keys },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer one of ten fixed sales questions for the signed-in company: monthly_revenue, top_products, best_customers, category_mix, average_order_value, orders_per_month, units_per_product, customer_cities, catalog_vs_sale_price or recent_orders. Runs a reviewed, parameterized SQL query; it never accepts SQL from the model.",
      inputSchema: z.object({
        question: z.enum(QUESTIONS).describe("The named question to run."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(50)
          .describe("Maximum rows for questions that return a list (1-50)."),
      }),
      outputSchema: z.object({
        question: z.enum(QUESTIONS),
        count: z.number(),
        rows: z.array(rowSchema),
      }),
      annotations: {
        title: "Answer a business question",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question, limit }) => {
      const spec = QUESTION_SPECS[question as BusinessQuestion];
      const rows = await forTenant(principal.orgId, (q) =>
        q.query(spec.sql, [principal.orgId, limit]),
      );

      return {
        content: [
          {
            type: "text",
            text: `${spec.title} for this company:\n${formatRows(rows)}`,
          },
        ],
        structuredContent: {
          question,
          count: rows.length,
          rows,
        },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat and normalized designs",
      description:
        "Run the same sales question against the old flat spreadsheet (staging.flat_sales) and the normalized tables, then report differences and data anomalies. Use this to explain why normalization matters. Choose monthly_revenue, top_products or best_customers.",
      inputSchema: z.object({
        question: z
          .enum(COMPARISON_QUESTIONS)
          .default("monthly_revenue")
          .describe("Which question to compare."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(50)
          .describe("Maximum rows for list results (1-50)."),
      }),
      outputSchema: z.object({
        question: z.enum(COMPARISON_QUESTIONS),
        flat: z.array(rowSchema),
        normalized: z.array(rowSchema),
        anomalies: rowSchema.nullable(),
        differences: z.array(z.string()),
      }),
      annotations: {
        title: "Compare flat and normalized designs",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question, limit }) => {
      const comparison = question as ComparisonQuestion;
      const [flat, normalized, anomalyRows] = await forTenant(
        principal.orgId,
        (q) =>
          Promise.all([
            q.query(FLAT_QUESTION_SQL[comparison], [principal.orgId, limit]),
            q.query(QUESTION_SPECS[comparison].sql, [principal.orgId, limit]),
            q.query(ANOMALIES_SQL, [principal.orgId]),
          ]),
      );

      const anomalies = anomalyRows[0] ?? null;
      const differences: string[] = [];

      if (flat.length !== normalized.length) {
        differences.push(
          `The flat and normalized results have different row counts (${flat.length} vs ${normalized.length}).`,
        );
      }
      if (numberValue(anomalies?.flat_multi_product_cells) > 0) {
        differences.push(
          `${numberValue(anomalies?.flat_multi_product_cells)} flat row(s) put more than one product in a single cell.`,
        );
      }
      if (
        numberValue(anomalies?.flat_city_variants) >
        numberValue(anomalies?.normalized_city_variants)
      ) {
        differences.push(
          "The same customer has different cities in the flat table, but one city in the normalized table.",
        );
      }
      if (
        numberValue(anomalies?.flat_price_variants) >
        numberValue(anomalies?.normalized_price_variants)
      ) {
        differences.push(
          "The same product has different catalog prices in the flat table, but one catalog price in the normalized table.",
        );
      }
      if (differences.length === 0) {
        differences.push(
          "No comparison differences found for this company. Seed the demo data into your company to see the anomalies.",
        );
      }

      return {
        content: [
          {
            type: "text",
            text: `Flat spreadsheet result:\n${formatRows(flat)}\n\nNormalized result:\n${formatRows(normalized)}\n\nAnomalies:\n${formatRows(anomalies ? [anomalies] : [])}\n\nWhat changed:\n- ${differences.join("\n- ")}`,
          },
        ],
        structuredContent: {
          question,
          flat,
          normalized,
          anomalies,
          differences,
        },
      };
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List this company's orders, newest first, one small page at a time. Filter by a date range, a customer name or a product name, and pass nextCursor from a previous result to page on. The company comes from the signed-in user's token, never from this tool's input.",
      inputSchema: z.object({
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Earliest order date, as YYYY-MM-DD."),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Latest order date, as YYYY-MM-DD."),
        customer: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .optional()
          .describe("Only orders whose customer name contains this text."),
        product: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .optional()
          .describe("Only orders that include a product whose name contains this text."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Orders per page (1-50)."),
        cursor: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe("The nextCursor from a previous list_orders result."),
      }),
      outputSchema: z.object({
        count: z.number(),
        orders: z.array(rowSchema),
        nextCursor: z.string().nullable(),
      }),
      annotations: {
        title: "List orders",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      try {
        const pageSize = Math.min(limit, 50);
        const offset = cursor ? decodeCursor(cursor) : null;
        const rows = await forTenant(principal.orgId, (q) =>
          q.query(LIST_ORDERS_SQL, [
            principal.orgId,
            from ?? null,
            to ?? null,
            customer ?? null,
            product ?? null,
            offset?.date ?? null,
            offset?.id ?? null,
            pageSize + 1,
          ]),
        );

        const hasMore = rows.length > pageSize;
        const orders = hasMore ? rows.slice(0, pageSize) : rows;
        const nextCursor =
          hasMore && orders.length > 0
            ? encodeCursor(orders[orders.length - 1])
            : null;

        return {
          content: [
            {
              type: "text",
              text: `Found ${orders.length} order${orders.length === 1 ? "" : "s"}${nextCursor ? " on this page. Pass nextCursor to see the next page." : "."}\n${formatRows(orders)}`,
            },
          ],
          structuredContent: { count: orders.length, orders, nextCursor },
        };
      } catch (error) {
        return toolFailure("list_orders", error);
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Summarize this company's sales by month, product or customer. Returns totals and revenue rather than raw order rows, so the answer fits the model's context. The company comes from the signed-in user's token, never from this tool's input.",
      inputSchema: z.object({
        group_by: z
          .enum(["month", "product", "customer"])
          .default("month")
          .describe("Summarize by calendar month, product or customer."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum groups to return (1-50)."),
      }),
      outputSchema: z.object({
        groupBy: z.enum(["month", "product", "customer"]),
        count: z.number(),
        rows: z.array(rowSchema),
      }),
      annotations: {
        title: "Summarize sales",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ group_by, limit }) => {
      try {
        const question = SUMMARY_QUESTIONS[group_by as SummaryGroupBy];
        const rows = await forTenant(principal.orgId, (q) =>
          q.query(QUESTION_SPECS[question].sql, [principal.orgId, limit]),
        );

        return {
          content: [
            {
              type: "text",
              text: `Sales summary by ${group_by} for this company:\n${formatRows(rows)}`,
            },
          ],
          structuredContent: { groupBy: group_by, count: rows.length, rows },
        };
      } catch (error) {
        return toolFailure("get_sales_summary", error);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Create an order for this company. Pass a customer_id and one or more product_id/quantity lines from this company's data. Get those ids with answer_business_question (customer_cities, best_customers, top_products or units_per_product all return ids). Every line is validated, the current catalog price is copied onto the order line, and the order and its lines are written in one transaction. The company comes from the signed-in user's token, never from this tool's input.",
      inputSchema: z.object({
        customer_id: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .describe("The customer_id of a customer in this company."),
        order_date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Order date as YYYY-MM-DD. Defaults to today."),
        items: z
          .array(
            z.object({
              product_id: z
                .string()
                .trim()
                .min(1)
                .max(128)
                .describe("The product_id of a product in this company."),
              quantity: z
                .number()
                .int()
                .min(1)
                .max(10000)
                .describe("Units ordered, from 1 to 10000."),
            }),
          )
          .min(1)
          .max(50)
          .describe("One line per product, with its quantity."),
      }),
      outputSchema: z.object({
        order: rowSchema,
      }),
      annotations: {
        title: "Create an order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customer_id, order_date, items }) => {
      try {
        const date = order_date ?? new Date().toISOString().slice(0, 10);
        if (date < "2025-01-01") {
          throw new ToolError("The order date must be 2025-01-01 or later.");
        }

        const productIds = items.map((item) => item.product_id);
        if (new Set(productIds).size !== productIds.length) {
          throw new ToolError(
            "Each product may appear once. Combine duplicate lines and try again.",
          );
        }

        const order = await forTenant(principal.orgId, async (q) => {
          const customers = await q.query(FIND_CUSTOMER_SQL, [
            principal.orgId,
            customer_id,
          ]);
          if (customers.length === 0) throw new ToolError(NOT_FOUND);

          const products = await q.query(FIND_PRODUCTS_SQL, [
            principal.orgId,
            productIds,
          ]);
          if (products.length !== productIds.length) throw new ToolError(NOT_FOUND);

          const orderId = `o-${crypto.randomUUID()}`;
          await q.query(INSERT_ORDER_SQL, [
            principal.orgId,
            orderId,
            customer_id,
            date,
          ]);
          await q.query(INSERT_ORDER_ITEMS_SQL, [
            principal.orgId,
            orderId,
            productIds,
            items.map((item) => item.quantity),
            items.map((_, index) => index + 1),
          ]);

          const created = await q.query(GET_ORDER_SQL, [
            principal.orgId,
            orderId,
          ]);
          if (created.length === 0) throw new ToolError(NOT_FOUND);
          return created[0];
        });

        return {
          content: [
            {
              type: "text",
              text: `Created order ${String(order.order_id)} for ${String(order.customer)}.\n${formatRows([order])}`,
            },
          ],
          structuredContent: { order },
        };
      } catch (error) {
        return toolFailure("create_order", error);
      }
    },
  );

  // Member lists are company-wide, so this tool checks the role from the token
  // and lets only owners and admins read the member table.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in your company with their names, emails and roles. Only company owners and admins can use this tool.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        count: z.number(),
        members: z.array(
          z.object({
            userId: z.string(),
            name: z.string(),
            email: z.string(),
            role: z.string(),
          }),
        ),
      }),
      annotations: {
        title: "List company members",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (principal.role !== "owner" && principal.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Only company owners and admins can list company members.",
            },
          ],
        };
      }

      const { results } = await env.DB.prepare(
        `SELECT user.id AS userId, user.name AS name, user.email AS email, member.role AS role
         FROM member
         JOIN user ON user.id = member.userId
         WHERE member.organizationId = ?
         ORDER BY user.name COLLATE NOCASE`,
      )
        .bind(principal.orgId)
        .all<{
          userId: string;
          name: string;
          email: string;
          role: string;
        }>();

      const members = results ?? [];
      return {
        content: [
          {
            type: "text",
            text: `Found ${members.length} company member${members.length === 1 ? "" : "s"}.`,
          },
        ],
        structuredContent: { count: members.length, members },
      };
    },
  );

  return server;
}

const handler = createMcpHandler(createServer);

function readSetCookies(headers: Headers): string[] {
  const candidate = headers as Headers & { getSetCookie?: () => string[] };
  if (candidate.getSetCookie) return candidate.getSetCookie();
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function cookieHeaderFrom(setCookies: string[]): string {
  return setCookies.map((cookie) => cookie.split(";")[0]).join("; ");
}

function redirect(location: string, setCookies: string[] = []): Response {
  const headers = new Headers({ location });
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} - Stockroom</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
    label { display: block; margin: 1rem 0 .25rem; font-weight: 600; }
    input { width: 100%; box-sizing: border-box; padding: .6rem; font: inherit; }
    button { margin-top: 1rem; padding: .7rem 1rem; font: inherit; cursor: pointer; }
    .row { display: flex; gap: .75rem; }
    .error { color: #b00020; }
    .muted { opacity: .75; }
  </style>
</head>
<body>${body}</body>
</html>`;
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "frame-ancestors 'none'",
      "x-frame-options": "DENY",
    },
  });
}

function errorPage(message: string): string {
  return page(
    "Request error",
    `<h1>Request error</h1><p class="error">${escapeHtml(message)}</p>`,
  );
}

function signInPage(url: URL, error = ""): string {
  const query = url.search.slice(1);
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom</h1>
<p class="muted">Use the email and password for your Stockroom account.</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/sign-in">
  <input type="hidden" name="oauth_query" value="${escapeHtml(query)}">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Sign in</button>
</form>
<p>New to Stockroom? <a href="/sign-up${url.search}">Create an account</a>.</p>`,
  );
}

function signUpPage(url: URL, error = ""): string {
  const query = url.search.slice(1);
  return page(
    "Create account",
    `<h1>Create your Stockroom account</h1>
<p class="muted">We create a personal company for you, so you can start right away.</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/sign-up">
  <input type="hidden" name="oauth_query" value="${escapeHtml(query)}">
  <label for="name">Your name</label>
  <input id="name" name="name" type="text" autocomplete="name" required>
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required>
  <button type="submit">Create account</button>
</form>
<p>Already have an account? <a href="/sign-in${url.search}">Sign in</a>.</p>`,
  );
}

function consentPage(url: URL): string {
  const clientId = url.searchParams.get("client_id") ?? "This application";
  const scopes = url.searchParams.get("scope") ?? "profile";
  const query = JSON.stringify(url.search.slice(1)).replace(/</g, "\\u003c");
  return page(
    "Authorize",
    `<h1>Connect ${escapeHtml(clientId)}</h1>
<p>${escapeHtml(clientId)} is asking to use your Stockroom account.</p>
<p class="muted">Requested scopes: ${escapeHtml(scopes)}</p>
<p>The app will be able to read sales data in your personal company. It cannot see another company's data.</p>
<button id="allow" type="button">Allow</button>
<button id="deny" type="button">Deny</button>
<p id="error" class="error"></p>
<script>
  const oauthQuery = ${query};
  async function send(accept) {
    const response = await fetch("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accept, oauth_query: oauthQuery })
    });
    const data = await response.json();
    if (data.url) {
      window.location.assign(data.url);
      return;
    }
    document.getElementById("error").textContent =
      data.message || data.error || "Consent failed. Please try again.";
  }
  document.getElementById("allow").addEventListener("click", () => send(true));
  document.getElementById("deny").addEventListener("click", () => send(false));
</script>`,
  );
}

async function ensurePersonalOrganization(auth: Auth, headers: Headers) {
  const session = await auth.api.getSession({ headers });
  if (!session) return;

  const organizations = await auth.api.listOrganizations({ headers });
  const active = organizations.find(
    (organization) => organization.id === session.session.activeOrganizationId,
  );
  if (active) return;

  if (organizations.length > 0) {
    await auth.api.setActiveOrganization({
      body: { organizationId: organizations[0].id },
      headers,
    });
    return;
  }

  const organization = await auth.api.createOrganization({
    body: {
      name: `${session.user.name}'s company`,
      slug: `org-${session.user.id.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}`,
    },
    headers,
  });

  await auth.api.setActiveOrganization({
    body: { organizationId: organization.id },
    headers,
  });
}

async function handleSignIn(request: Request, auth: Auth): Promise<Response> {
  const form = await request.formData();
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const oauthQuery = String(form.get("oauth_query") ?? "");

  try {
    const { headers } = await auth.api.signInEmail({
      body: { email, password },
      headers: request.headers,
      returnHeaders: true,
    });
    const setCookies = readSetCookies(headers);
    await ensurePersonalOrganization(
      auth,
      new Headers({ cookie: cookieHeaderFrom(setCookies) }),
    );
    return redirect(
      oauthQuery ? `/api/auth/oauth2/authorize?${oauthQuery}` : "/",
      setCookies,
    );
  } catch (error) {
    console.error("Sign-in failed", error);
    return htmlResponse(
      signInPage(new URL(request.url), "Sign-in failed. Check your email and password."),
      400,
    );
  }
}

async function handleSignUp(request: Request, auth: Auth): Promise<Response> {
  const form = await request.formData();
  const name = String(form.get("name") ?? "");
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const oauthQuery = String(form.get("oauth_query") ?? "");

  try {
    const { headers } = await auth.api.signUpEmail({
      body: { name, email, password },
      headers: request.headers,
      returnHeaders: true,
    });
    const setCookies = readSetCookies(headers);
    await ensurePersonalOrganization(
      auth,
      new Headers({ cookie: cookieHeaderFrom(setCookies) }),
    );
    return redirect(
      oauthQuery ? `/api/auth/oauth2/authorize?${oauthQuery}` : "/",
      setCookies,
    );
  } catch (error) {
    console.error("Sign-up failed", error);
    return htmlResponse(
      signUpPage(new URL(request.url), "Could not create the account. Try another email."),
      400,
    );
  }
}

function stringClaim(
  claims: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = claims[key];
  return typeof value === "string" ? value : undefined;
}

async function resolvePrincipal(claims: Record<string, unknown>) {
  const userId = stringClaim(claims, "sub");
  const orgId = stringClaim(claims, "org_id");
  if (!userId || !orgId) return null;

  const membership = await env.DB.prepare(
    `SELECT role FROM member WHERE userId = ? AND organizationId = ?`,
  )
    .bind(userId, orgId)
    .first<{ role: string }>();

  if (!membership) return null;

  return { userId, orgId, role: membership.role } satisfies Principal;
}

async function handleMcp(request: Request): Promise<Response> {
  const auth = createAuth(request);
  const resource = new URL("/mcp", request.url).href;

  const protectedHandler = requireMcpAuth(
    auth,
    async (mcpRequest, claims) => {
      const principal = await resolvePrincipal(
        claims as Record<string, unknown>,
      );
      if (!principal) {
        return new Response(
          "Forbidden: this token is not valid for a current company membership.",
          { status: 403 },
        );
      }

      return handler.fetch(mcpRequest, {
        authInfo: {
          token: String(claims.jti ?? claims.sub ?? "access-token"),
          clientId: String(claims.azp ?? claims.client_id ?? "unknown"),
          scopes:
            typeof claims.scope === "string"
              ? claims.scope.split(" ").filter(Boolean)
              : [],
          expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
          resource: new URL(resource),
          extra: principal,
        },
      });
    },
    { resource },
  );

  return protectedHandler(request);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return handler.fetch(request);
      }
      return handleMcp(request);
    }

    const auth = createAuth(request);

    if (
      url.pathname.startsWith("/api/auth") ||
      url.pathname.startsWith("/.well-known/")
    ) {
      return auth.handler(request);
    }

    const isAuthForm =
      url.pathname === "/sign-in" || url.pathname === "/sign-up";

    if (request.method === "POST" && isAuthForm) {
      if (request.headers.get("origin") !== url.origin) {
        return new Response("Forbidden", { status: 403 });
      }
    }

    if (url.pathname === "/sign-in") {
      if (request.method === "POST") return handleSignIn(request, auth);

      const session = await auth.api.getSession({ headers: request.headers });
      if (session) {
        await ensurePersonalOrganization(auth, request.headers);
        const oauthQuery = url.search.slice(1);
        return redirect(
          oauthQuery ? `/api/auth/oauth2/authorize?${oauthQuery}` : "/",
        );
      }
      return htmlResponse(signInPage(url));
    }

    if (url.pathname === "/sign-up") {
      if (request.method === "POST") return handleSignUp(request, auth);

      const session = await auth.api.getSession({ headers: request.headers });
      if (session) {
        await ensurePersonalOrganization(auth, request.headers);
        const oauthQuery = url.search.slice(1);
        return redirect(
          oauthQuery ? `/api/auth/oauth2/authorize?${oauthQuery}` : "/",
        );
      }
      return htmlResponse(signUpPage(url));
    }

    if (url.pathname === "/consent") {
      const oauthQuery = url.search.slice(1);
      if (!oauthQuery) {
        return htmlResponse(errorPage("Missing OAuth request."), 400);
      }

      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) return redirect(`/sign-in?${oauthQuery}`);

      await ensurePersonalOrganization(auth, request.headers);
      return htmlResponse(consentPage(url));
    }

    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-06",
        mcp: new URL("/mcp", request.url).href,
        signIn: new URL("/sign-in", request.url).href,
      });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;


