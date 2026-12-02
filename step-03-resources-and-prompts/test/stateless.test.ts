import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

// The JSON-RPC result is dynamic per tool, so it stays loosely typed here.
type RpcBody = {
  result?: any; // eslint-disable-line -- tool results vary by tool
  error?: { code: number; message: string };
};

// Send one raw JSON-RPC request to the Worker under test. Works for tools,
// resources and prompts because they all share the same POST /mcp endpoint.
async function rpc(
  method: string,
  params: Record<string, unknown>,
  id = 1,
): Promise<RpcBody> {
  const res = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return readRpcBody(res);
}

// Convenience wrapper for the most common request in these tests.
async function callTool(
  name: string,
  args: Record<string, unknown>,
  id = 1,
): Promise<RpcBody> {
  return rpc("tools/call", { name, arguments: args }, id);
}

// The handler may answer with plain JSON or an SSE stream; read either.
async function readRpcBody(res: Response): Promise<RpcBody> {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const text = await res.text();
    const dataLine = text
      .split("\n")
      .find((line) => line.startsWith("data:"));
    if (!dataLine) {
      throw new Error(`No SSE data line in response: ${text}`);
    }
    return JSON.parse(dataLine.slice("data:".length).trim());
  }
  return res.json();
}

describe("notes toolset", () => {
  beforeEach(async () => {
    let cursor: string | undefined;
    do {
      const page = await env.NOTES.list({ prefix: "note:", cursor });
      await Promise.all(page.keys.map((key) => env.NOTES.delete(key.name)));
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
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
