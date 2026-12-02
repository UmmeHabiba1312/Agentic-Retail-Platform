# Step 02: Designing Good Tools — Notes

**Live `/mcp` URL:** https://learn-mcp-step-02.learn-mcp.workers.dev/mcp

This step replaces the demo tools with a notes toolset stored in Cloudflare Workers KV, so notes survive between requests even when a different copy of the Worker answers the next call.

## Tools

| Tool | Kind | What it does |
| --- | --- | --- |
| `list_notes` | read (`readOnlyHint`) | Newest-first previews (id, title, createdAt), `limit` 1-100 (default 20). |
| `get_note` | read (`readOnlyHint`) | One note by UUID, including its full body. |
| `create_note` | write | Creates a note (title 1-120, body 1-5000) and returns its id. |
| `delete_note` | destructive (`destructiveHint`) | Permanently deletes one note by UUID. |

Every tool returns structured content (`structuredContent`) plus a short text summary, and uses a tight Zod schema. Missing notes return a recoverable `isError` message that points to `list_notes`.

## Why KV, not memory

Cloudflare may route the next request to a different copy of the Worker. Anything kept in module memory would silently disappear. Notes go in the `NOTES` KV namespace, which every copy can read.

## KV namespace

Created once with `npx wrangler kv namespace create NOTES`; its id is set in `wrangler.jsonc`. Do not commit tokens.
```bash
npx wrangler login
npx wrangler kv namespace create NOTES
```

Copy the printed `id = "..."` and replace `<PUT_YOUR_KV_NAMESPACE_ID_HERE>` in `wrangler.jsonc`.

## Run locally

```bash
npm install
npm run dev
```

Open the MCP Inspector against `http://127.0.0.1:8787/mcp`, or use curl:

```bash
curl -s http://127.0.0.1:8787/mcp \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Call with Karachi Foods","body":"Spoke to Ali. Wants a price list on Friday."}}}'
```

## Test

```bash
npm test
```

Four tests run in the Workers runtime: create/list/read, delete then a recoverable not-found error, 20 concurrent creates all kept in KV, and a bad UUID rejected by the schema.

Type-check with `npm run typecheck`.

## Deploy

```bash
npm run deploy
```

Append `/mcp` to the printed `https://learn-mcp-step-02.<subdomain>.workers.dev` URL.

## Five prompts to test tool selection in Claude and ChatGPT

1. "Save a note: I called Ali at Karachi Foods and he wants a price list by Friday." → `create_note`
2. "What notes do we have?" → `list_notes`
3. "Show me every note we've saved." → `list_notes` (not `get_note`)
4. "Read me the note about the Karachi Foods price list." → `list_notes` then `get_note`
5. "Delete the note about the Karachi Foods price list." → `list_notes` then `delete_note` (the host should confirm the destructive call)

## Bad vs. good comparison

- `src/bad-tool-example.ts` — a deliberately weak tool, not registered.
- `tool-design-comparison.md` — why the specific, tightly typed notes tools are chosen correctly more often.

## Files

- `src/index.ts` — notes tools, KV helpers, stateless handler.
- `src/bad-tool-example.ts` — the weak example for comparison.
- `test/stateless.test.ts` — the four tests above.
- `wrangler.jsonc` — Worker `learn-mcp-step-02` plus the `NOTES` KV binding.

## What I'd do differently

- KV `list()` is eventually consistent, so a just-created note may not appear in `list_notes` right away. If "show it immediately" matters, use D1 or Neon.
- Tests must run against local KV, not remote: remote KV left junk notes and made two tests fail until I removed `remote: true`.