import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Send one raw JSON-RPC tools/call to the deployed-in-test Worker.
async function callGreet(name: string, id: number): Promise<Response> {
  return SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
}

// The handler may answer with plain JSON or with an SSE stream; read either.
async function readRpcBody(res: Response): Promise<any> {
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

describe("stateless greet tool", () => {
  it("answers 20 concurrent calls with each caller's own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `caller-${i}`);

    const responses = await Promise.all(
      names.map((name, i) => callGreet(name, i + 1)),
    );
    const bodies = await Promise.all(responses.map(readRpcBody));

    bodies.forEach((body, i) => {
      const text = body?.result?.content?.[0]?.text ?? "";
      expect(body.error, JSON.stringify(body.error)).toBeUndefined();
      expect(text).toContain(names[i]);
    });
  });
});
