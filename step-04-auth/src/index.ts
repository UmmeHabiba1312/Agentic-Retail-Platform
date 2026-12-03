import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { env } from "cloudflare:workers";
import { z } from "zod/v4";
import { createAuth, type Auth } from "./auth";

// A note belongs to one user inside one company. Notes live in Workers KV
// under a tenant-prefixed key, never in the Worker's memory.
type Note = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
};

// The verified access token gives us these three values. No tool ever takes a
// company or user id as input.
type Principal = {
  userId: string;
  orgId: string;
  role: string;
};

const noteIdSchema = z.string().uuid();

const notePrefix = (principal: Principal) =>
  `org:${principal.orgId}:user:${principal.userId}:note:`;

const noteKey = (principal: Principal, id: string) =>
  `${notePrefix(principal)}${id}`;

const noteUri = (id: string) => `note://${id}`;

async function readNote(principal: Principal, id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(noteKey(principal, id), "json");
}

// KV list is paginated, so follow the cursor until it is done. The prefix makes
// sure a user only sees their own notes inside their own company.
async function readAllNotes(principal: Principal): Promise<Note[]> {
  const notes: Note[] = [];
  let cursor: string | undefined;

  do {
    const page = await env.NOTES.list({
      prefix: notePrefix(principal),
      cursor,
    });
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

async function listNoteResources(principal: Principal): Promise<{
  resources: {
    uri: string;
    name: string;
    title: string;
    description: string;
    mimeType: string;
  }[];
}> {
  const notes = await readAllNotes(principal);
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
    name: "learn-mcp-step-04",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List your account notes, newest first, as previews with each note's id, title and createdAt. Use get_note to read a note's full body. This does not search note text.",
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
      const all = await readAllNotes(principal);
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
        "Read one of your account notes by id, including its full body. Use list_notes first if you only know the title.",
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
      const note = await readNote(principal, id);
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
        "Create a new note in your account with a short title and a body. Returns the new note's id, which you can pass to get_note or delete_note.",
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
      await env.NOTES.put(noteKey(principal, note.id), JSON.stringify(note));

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
        "Permanently delete one of your account notes by id. This cannot be undone. Use list_notes to find the id.",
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
      const existing = await readNote(principal, id);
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

      await env.NOTES.delete(noteKey(principal, id));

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

  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: () => listNoteResources(principal),
    }),
    {
      title: "Account note",
      description: "A Stockroom account note, addressed as note://<id>.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const raw = Array.isArray(variables.id) ? variables.id[0] : variables.id;

      const parsed = noteIdSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error("Invalid note id: expected a UUID.");
      }
      const id = parsed.data;

      const note = await readNote(principal, id);
      if (!note) {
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
    const redirectUri = url.searchParams.get("redirect_uri");
  const redirectHost =
    redirectUri && URL.canParse(redirectUri)
      ? new URL(redirectUri).host
      : "unknown";
  const query = JSON.stringify(url.search.slice(1)).replace(/</g, "\\u003c");
  return page(
    "Authorize",
    `<h1>Connect ${escapeHtml(clientId)}</h1>
<p>${escapeHtml(clientId)} is asking to use your Stockroom account.</p>
<p>After you click Allow, you will be sent to: <strong>${escapeHtml(redirectHost)}</strong></p>
<p class="muted">Requested scopes: ${escapeHtml(scopes)}</p>
<p>The app will be able to list, read, create and delete your notes. If you are a company owner or admin, it can also read members' names and emails. It cannot see another company's data.</p>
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
        name: "learn-mcp-step-04",
        mcp: new URL("/mcp", request.url).href,
        signIn: new URL("/sign-in", request.url).href,
      });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;


