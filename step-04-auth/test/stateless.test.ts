import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth";

// The JSON-RPC result is dynamic per tool, so it stays loosely typed here.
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

// Sign a test JWT with the same key Better Auth uses to verify MCP requests.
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

  let cursor: string | undefined;
  do {
    const page = await env.NOTES.list({ prefix: "org:", cursor });
    await Promise.all(page.keys.map((key) => env.NOTES.delete(key.name)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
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

// Send one raw JSON-RPC request to the Worker under test. Works for tools,
// resources and prompts because they all share the same POST /mcp endpoint.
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
  };
  headers["mcp-method"] = method;
  const nameSource =
    method === "resources/read"
      ? params.uri
      : method === "tools/call" || method === "prompts/get"
        ? params.name
        : undefined;
  if (typeof nameSource === "string") headers["mcp-name"] = nameSource;
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await SELF.fetch(RESOURCE, {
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

// Convenience wrapper for the most common request in these tests.
async function callTool(
  name: string,
  args: Record<string, unknown>,
  token = ownerAToken,
  id = 1,
): Promise<RpcBody> {
  return rpc("tools/call", { name, arguments: args }, token, id);
}

// The handler may answer with plain JSON or an SSE stream; read either.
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

describe("notes toolset", () => {
  beforeEach(async () => {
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

  it("creates, lists and reads a note", async () => {
    const created = await callTool("create_note", {
      title: "Call with Karachi Foods",
      body: "Spoke to Ali. Wants a price list on Friday.",
    });
    expect(created.error).toBeUndefined();
    const note = created.result?.structuredContent?.note;
    expect(note.title).toBe("Call with Karachi Foods");

    const listed = await callTool("list_notes", {});
    expect(listed.result?.structuredContent?.count).toBe(1);

    const got = await callTool("get_note", { id: note.id });
    expect(got.result?.structuredContent?.note.body).toContain("Ali");
  });

  it("keeps notes private to each user in the same company", async () => {
    const created = await callTool("create_note", {
      title: "Owner only",
      body: "This belongs to Ayesha, not Bilal.",
    });
    const id = created.result?.structuredContent?.note.id;

    const memberRead = await callTool("get_note", { id }, memberAToken);
    expect(memberRead.result?.isError).toBe(true);
    expect(memberRead.result?.content?.[0]?.text).toContain("not found");
  });

  it("keeps notes private across companies", async () => {
    const created = await callTool("create_note", {
      title: "Karachi secret",
      body: "Lahore must never see this.",
    });
    const id = created.result?.structuredContent?.note.id;

    const otherCompanyRead = await callTool("get_note", { id }, ownerBToken);
    expect(otherCompanyRead.result?.isError).toBe(true);
    expect(otherCompanyRead.result?.content?.[0]?.text).toContain("not found");

    const otherCompanyList = await callTool("list_notes", {}, ownerBToken);
    expect(otherCompanyList.result?.structuredContent?.count).toBe(0);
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

  it("deletes a note and reports a recoverable not-found error afterwards", async () => {
    const created = await callTool("create_note", {
      title: "Temporary note",
      body: "Delete me.",
    });
    const id = created.result?.structuredContent?.note.id;

    const deleted = await callTool("delete_note", { id });
    expect(deleted.result?.structuredContent?.deleted).toBe(true);

    const got = await callTool("get_note", { id });
    expect(got.result?.isError).toBe(true);
    expect(got.result?.content?.[0]?.text).toContain("not found");
  });

  it("keeps 20 concurrently created notes in KV", async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        callTool(
          "create_note",
          { title: `Note ${i}`, body: `Body ${i}` },
          ownerAToken,
          i + 1,
        ),
      ),
    );

    const listed = await callTool("list_notes", { limit: 100 });
    expect(listed.result?.structuredContent?.count).toBe(20);
  });

  it("rejects a badly formed note id before running the tool", async () => {
    const got = await callTool("get_note", { id: "not-a-uuid" });
    expect(got.result?.isError).toBe(true);
    expect(got.result?.content?.[0]?.text).toContain("Invalid UUID");
  });

  it("lists each note as a resource and reads it by URI", async () => {
    const created = await callTool("create_note", {
      title: "Resource note",
      body: "This note is also readable as a resource.",
    });
    const id = created.result?.structuredContent?.note.id;

    const listed = await rpc("resources/list", {});
    const resource = listed.result?.resources?.find(
      (entry: { uri: string }) => entry.uri === `note://${id}`,
    );
    expect(resource?.name).toBe("Resource note");

    const read = await rpc("resources/read", { uri: `note://${id}` });
    expect(read.result?.contents?.[0]?.text).toContain(
      "This note is also readable as a resource.",
    );
  });

  it("rejects a badly formed note id on resources/read", async () => {
    const read = await rpc("resources/read", { uri: "note://not-a-uuid" });
    expect(read.result).toBeUndefined();
    expect(read.error).toBeDefined();
    expect(read.error?.message).toContain("Invalid note id");
  });

  it("reports a missing note on resources/read", async () => {
    const read = await rpc("resources/read", {
      uri: "note://00000000-0000-4000-8000-000000000000",
    });
    expect(read.result).toBeUndefined();
    expect(read.error?.message).toContain("was not found");
  });

  it("exposes the note://{id} resource template", async () => {
    const templates = await rpc("resources/templates/list", {});
    const template = templates.result?.resourceTemplates?.find(
      (entry: { uriTemplate: string }) => entry.uriTemplate === "note://{id}",
    );
    expect(template).toBeDefined();
  });

  it("returns the summarize_notes prompt with and without a tag", async () => {
    const general = await rpc("prompts/get", {
      name: "summarize_notes",
      arguments: {},
    });
    expect(general.result?.messages?.[0]?.content?.text).toContain(
      "Summarize my account notes",
    );

    const tagged = await rpc("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "Karachi Foods" },
    });
    expect(tagged.result?.messages?.[0]?.content?.text).toContain(
      "Karachi Foods",
    );
  });

  it("lists the summarize_notes prompt", async () => {
    const prompts = await rpc("prompts/list", {});
    const prompt = prompts.result?.prompts?.find(
      (entry: { name: string }) => entry.name === "summarize_notes",
    );
    expect(prompt?.description).toContain("Summarize");
  });
});




