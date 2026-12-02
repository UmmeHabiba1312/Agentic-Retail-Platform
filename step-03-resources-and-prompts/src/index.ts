import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// A note belongs to Stockroom's account history. Notes live in Workers KV
// (binding NOTES), not in the Worker's memory: Cloudflare may answer the next
// call with a different copy of the Worker, so memory would silently lose data.
type Note = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
};

const NOTE_PREFIX = "note:";
const noteKey = (id: string) => `${NOTE_PREFIX}${id}`;
const noteUri = (id: string) => `note://${id}`;

// One rule for every entry point: tools and the note:// resource both use it.
const noteIdSchema = z.string().uuid();

// Read one note. Returns null when the id does not exist, so callers can return
// a recoverable "not found" error instead of throwing.
async function readNote(id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(noteKey(id), "json");
}

// Read every note. KV list is paginated, so follow the cursor until it is done.
// Fine for a notes demo; real business data moves to Postgres in step 5.
async function readAllNotes(): Promise<Note[]> {
  const notes: Note[] = [];
  let cursor: string | undefined;

  do {
    const page = await env.NOTES.list({ prefix: NOTE_PREFIX, cursor });
    const values = await Promise.all(
      page.keys.map((key) => env.NOTES.get<Note>(key.name, "json")),
    );
    for (const value of values) {
      if (value) notes.push(value);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return notes;
}

// The resource template's list callback backs `resources/list`. The host app
// browses these entries and lets the user attach one by URI; the model never
// picks a resource on its own, which is why notes stay reachable through both
// tools (model) and resources (app or user).
async function listNoteResources(): Promise<{
  resources: {
    uri: string;
    name: string;
    title: string
    description: string;
    mimeType: string;
  }[];
}> {
  const notes = await readAllNotes();
  notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    resources: notes.map((note) => ({
      uri: noteUri(note.id),
      name: note.title,
      title: note.title,
      description: `Account note created ${note.createdAt}.`,
      mimeType: "text/plain",
    })),
  };
}

const noteSchema = z.object({
  id: noteIdSchema,
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
});

// Build a fresh MCP server for each request. Nothing that belongs to a request
// is stored in module scope, so concurrent callers can never see each other's data.
function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List account notes, newest first, as previews with each note's id, title and createdAt. Use get_note to read a note's full body. This does not search note text.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(20)
          .describe("Maximum number of notes to return (1-100)."),
      }),
      outputSchema: z.object({
        count: z.number(),
        notes: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            createdAt: z.string(),
          }),
        ),
      }),
      annotations: {
        title: "List notes",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit }) => {
      const all = await readAllNotes();
      all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const notes = all
        .slice(0, limit)
        .map(({ id, title, createdAt }) => ({ id, title, createdAt }));
      const summary =
        all.length === 0
          ? "No notes yet."
          : `Showing ${notes.length} of ${all.length} notes.`;

      return {
        content: [
          { type: "text", text: `${summary}\n${JSON.stringify(notes, null, 2)}` },
        ],
        structuredContent: { count: notes.length, notes },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get note",
      description:
        "Read one account note by id, including its full body. Use list_notes first if you only know the title.",
      inputSchema: z.object({
        id: noteIdSchema.describe(
          "The note id returned by list_notes or create_note.",
        ),
      }),
      outputSchema: z.object({ note: noteSchema }),
      annotations: {
        title: "Get note",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await readNote(id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Note ${id} was not found. Use list_notes to see the available note ids.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Note "${note.title}" (${note.createdAt}):\n${note.body}`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description:
        "Create a new account note with a short title and a body. Returns the new note's id, which you can pass to get_note or delete_note.",
      inputSchema: z.object({
        title: z
          .string()
          .min(1)
          .max(120)
          .describe("Short title, for example 'Call with Karachi Foods'."),
        body: z
          .string()
          .min(1)
          .max(5000)
          .describe(
            "The note text: who you spoke to, what they want, and any follow-up date.",
          ),
      }),
      outputSchema: z.object({ note: noteSchema }),
      annotations: {
        title: "Create note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, body }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        createdAt: new Date().toISOString(),
      };
      await env.NOTES.put(noteKey(note.id), JSON.stringify(note));

      // Tell clients that already hold an open resource-list subscription on
      // this same handler that a new note resource exists. Clients without a
      // subscriptions/listen stream ignore it, which is fine for this step.
      handler.notify.resourcesChanged();

      return {
        content: [
          { type: "text", text: `Created note ${note.id}: "${note.title}".` },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete note",
      description:
        "Permanently delete one account note by id. This cannot be undone. Use list_notes to find the id.",
      inputSchema: z.object({
        id: noteIdSchema.describe("The id of the note to delete."),
      }),
      outputSchema: z.object({ deleted: z.boolean(), id: z.string() }),
      annotations: {
        title: "Delete note",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const existing = await readNote(id);
      if (!existing) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Note ${id} was not found, so nothing was deleted. Use list_notes to see the available note ids.`,
            },
          ],
        };
      }

      await env.NOTES.delete(noteKey(id));

      handler.notify.resourcesChanged();

      return {
        content: [
          {
            type: "text",
            text: `Deleted note ${id} ("${existing.title}").`,
          },
        ],
        structuredContent: { deleted: true, id },
      };
    },
  );

  // Resources are app-controlled: the host lists them and the user chooses one
  // to attach. One template (`note://{id}`) covers every note, so we do not
  // register a separate resource per note.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", { list: listNoteResources }),
    {
      title: "Account note",
      description: "A Stockroom account note, addressed as note://<id>.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const raw = Array.isArray(variables.id) ? variables.id[0] : variables.id;

      // Validate before touching KV, so arbitrary strings never become KV keys.
      const parsed = noteIdSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error("Invalid note id: expected a UUID.");
      }
      const id = parsed.data;

      const note = await readNote(id);
      if (!note) {
        // Unlike a tool, a resource read has no recoverable-result shape, so a
        // missing note becomes a protocol error (JSON-RPC error) for the client.
        throw new Error(`Note ${id} was not found.`);
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\n\n${note.body}\n\nCreated: ${note.createdAt}`,
          },
        ],
      };
    },
  );

  // Prompts are user-controlled: a person picks one from the client's menu and
  // fills in its arguments. The handler only builds a message; the model decides
  // which tools or resources to use when it answers.
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description:
        "Summarize this week's account notes, optionally focused on one account or topic.",
      argsSchema: z.object({
        tag: z
          .string()
          .max(60)
          .optional()
          .describe(
            "Optional account or topic to focus on, for example 'Karachi Foods'.",
          ),
      }),
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: tag
              ? `Summarize my account notes about "${tag}". Use list_notes to find them, then get_note or the matching note:// resource to read each full note. Group the points by account, list every follow-up date, and finish with next actions.`
              : "Summarize my account notes for this week. Use list_notes to find them, then get_note or the matching note:// resource to read each full note. Group the points by account, list every follow-up date, and finish with next actions.",
          },
        },
      ],
    }),
  );

  return server;
}

// The stateless handler is created once. Per request it calls createServer(),
// which builds a new MCP server and registers the tools, resources and prompt.
// Notes survive between requests because they live in KV, not in this module.
// Notifications go through `handler.notify`, so the handler must outlive a
// request: a per-request handler could not reach an open subscriptions stream.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;