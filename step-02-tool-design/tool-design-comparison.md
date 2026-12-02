# Bad vs. good tool design

The model never reads the server's code. It chooses a tool from the name, the
description and the input schema alone. So the tool definition *is* the
interface, and a vague definition produces vague, wrong calls.

## The bad design (`src/bad-tool-example.ts`)

```ts
{
  name: "note",
  description: "Does stuff with notes.",
  inputSchema: z.object({
    data: z.any(),
    action: z.string(),
  }),
}
```

Problems:

- **Vague name.** `note` does not say whether it reads, lists, creates or deletes.
- **Vague description.** "Does stuff with notes" tells the model nothing about
  when to use this tool or what it returns.
- **Loose schema.** `data: z.any()` accepts anything, and `action: z.string()`
  lets the model invent values like `"save"`, `"fetch"` or `"remove"`. Bad calls
  reach the handler and fail there, instead of being prevented at the boundary.
- **One blurry tool.** A single tool that both reads and writes breaks the
  read/write split, so the host cannot auto-approve reads or confirm writes.
- **No annotations.** The host assumes the worst case (dangerous, not
  idempotent), so every call may interrupt the user.
- **Unstructured output.** The model gets a bare string with no ids it can use
  in a follow-up call.

## The good design (the notes toolset in `src/index.ts`)

- **Specific names:** `list_notes`, `get_note`, `create_note`, `delete_note`.
  The verb says exactly what happens.
- **Descriptions that disambiguate:** each says what it does, what it returns,
  and when to use a sibling instead (for example, "Use get_note to read a
  note's full body").
- **Tight schemas:** an id must be a UUID; title and body have length caps; the
  list limit is an integer from 1 to 100 with a default. Invalid calls are
  rejected before any data is touched.
- **Read/write split with annotations:** read tools set `readOnlyHint: true`;
  `delete_note` sets `destructiveHint: true`. The host can auto-approve safe
  reads and ask before a destructive delete.
- **Structured output:** every success returns `structuredContent` with stable
  fields (ids, timestamps) plus a short text summary, so the model can chain
  calls (create, then get by the returned id).
- **Recoverable errors:** a missing note returns a clear message that points to
  the next step ("Use list_notes to see the available note ids") instead of
  throwing.

## Result

With four specific, tightly typed tools, the model picks the right one and
supplies valid arguments on the first try. With the single vague `note` tool, it
has to guess the action, guesses wrong, and the user sees a failure. Better tool
design means fewer wrong calls, fewer wasted tokens and safer confirmations.
