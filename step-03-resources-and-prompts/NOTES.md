Live `/mcp` URL: https://learn-mcp-step-03.learn-mcp.workers.dev/mcp

# Step 03 — Resources and Prompts
## What changed from step 02

- Copied the step-02 source and config into this folder and renamed the Worker to
  `learn-mcp-step-03` (so both steps deploy side by side).
- Kept all four tools: `list_notes`, `get_note`, `create_note`, `delete_note`.
- Added a `note://{id}` resource template. `resources/list` returns every note as
  a resource, and `resources/read` returns the note's title, body and timestamp.
- Added the prompt `summarize_notes` with an optional `tag` argument.
- `create_note` and `delete_note` now call `handler.notify.resourcesChanged()`.
- Reused the step-02 `NOTES` KV namespace, so notes created in step 02 already
  appear as resources here. (Create a separate namespace and change the `id` in
  `wrangler.jsonc` if you want this step fully isolated.)

## Why the notification is narrow (and why that is fine here)

`handler.notify.resourcesChanged()` publishes `notifications/resources/list_changed`
only to open `subscriptions/listen` streams owned by **this handler instance** in
**this Worker isolate**. It does not persist a message and does not broadcast to
other isolates, other Workers or clients with no open stream.

That is fine for this step because the notification is only a hint: resources
are read on demand, and a client can list or read them whenever it needs to. It
would matter for a live dashboard that must push changes; step 11's Durable
Objects provide strongly consistent per-user state, and cross-isolate fan-out
would need a shared event bus.

## Why prompts are rarely used today, and how skills differ

MCP prompts are still in the spec, but few servers ship them. Clients surface
them differently or not at all, users must discover a menu, and a prompt mostly
injects instructions the model could load another way.

A skill served over MCP (step 10) is different:

- **Who picks it:** the model loads a skill when a task matches its description;
  a person picks a prompt from the client UI.
- **When it loads:** a skill loads on demand, at the moment the model needs the
  procedure; a prompt is injected when the user runs it, before the task starts.
- **Why it travels better:** a skill is a `skill://` resource plus a description,
  so A client with Skills over MCP support can discover and load it; support still varies, so a plain-tool fallback matters; prompts depend on
  per-client UI.

So `summarize_notes` stays here as one small example of the prompt primitive,
while the reusable summarization procedure belongs in a skill in step 10.

## Tool, resource or prompt? (feature review)

Who controls each primitive: the **model** chooses tools, the **app or user**
chooses resources, and the **user** chooses prompts.

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model decides when to search or preview, and the result depends on its `limit`. |
| `get_note` | Tool | The model chooses which note to read by id and needs the structured result. |
| `create_note` | Tool | It has a side effect and takes model-chosen, validated input. |
| `delete_note` | Tool | A destructive side effect; annotated and, from step 16, confirmed with elicitation. |
| `note://{id}` | Resource template | Read-only data at a fixed address that the host/user deliberately attaches. |
| `resources/list` | Resource listing | The app browses what can be attached; this is not a model decision. |
| `summarize_notes` | Prompt | A repeatable, user-picked starting message with no side effects. |

Nothing needs to move in this step. The candidate is the "weekly summary"
procedure, which becomes a skill in step 10; the prompt stays only as a small
teaching example.

## Deploy

From `step-03-resources-and-prompts/`:

```bash
npm install
npm run typecheck
npm test
npm run deploy
```

`wrangler.jsonc` reuses the step-02 `NOTES` KV namespace. After deploying,
confirm the URL above answers; if Cloudflare chose a different hostname, update
the first line of this file.

## Testing in the clients

### claude.ai / Claude Desktop

1. Add the connector with the `/mcp` URL.
2. **Resource:** open the connector's resources/attachment menu, pick a note
   (shown by its title), attach it to the chat and ask a question about it.
3. **Prompt:** open the prompt/slash menu, choose "Summarize my notes", optionally
   enter a tag such as `Karachi Foods`, and run it.

### ChatGPT (custom MCP server / Plugins)

- Observed 3 Dec 2026: ChatGPT showed [kya dikha]. No option for resources or prompts found. If it  shows tools
  only, use the tools to demonstrate the same data and record in `chatgpt.png`
  how the UI behaves today.
- If resources and prompts are visible, attach a `note://` resource and run
  `summarize_notes` the same way.

### MCP Inspector (fallback)

- Run `npx @modelcontextprotocol/inspector`, connect to the deployed `/mcp` URL,
  then use the **Resources** and **Prompts** tabs to list, read and get.
- Inspector is the fallback when a chat client does not surface resources or
  prompts yet.

## Local verification

- `npm run typecheck` passes (`wrangler types && tsc`).
- `npm test` passes: 8 tests (the step-02 tool tests plus resource listing,
  resource template, resource reading, and prompt listing/get).

## Submission checklist

- [ ] Deployed and the `/mcp` URL works
- [ ] `claude.png` and `chatgpt.png` show a note attached as a resource and the
      prompt run (or the Inspector, for a client without them)
- [ ] This file starts with the live `/mcp` URL
- [ ] Committed, tagged `step-03-done`, and pushed
