Live `/mcp` URL: https://learn-mcp-step-04.learn-mcp.workers.dev/mcp

# Step 04 - Authorization with Better Auth and D1

## What changed from step 03

- Copied the step-03 source and config into this folder and renamed the Worker
  to `learn-mcp-step-04`.
- Added Better Auth with the JWT, organization and MCP plugins. Better Auth uses
  Cloudflare D1 only for auth data.
- Added `migrations/0001_auth.sql`, generated from `src/auth.cli.ts` with the
  Better Auth CLI.
- Protected `/mcp` with `requireMcpAuth`. Requests without a valid token get a
  401 with MCP protected-resource discovery metadata.
- Every user now has a personal company and an organization role. A first
  sign-in creates the company and sets it active.
- Notes are still in Workers KV, but every key now starts with the company and
  user:
  `org:<orgId>:user:<userId>:note:<noteId>`.
- Added the admin-only `list_company_members` tool.
- Added `vitest.config.ts` and `test/setup.ts` so tests apply the D1 migration
  and supply a test-only `BETTER_AUTH_SECRET`.

## Auth design

### Per-request Better Auth instance

`createAuth(request)` builds a Better Auth instance inside each Worker request.
A module-level instance can cache the D1 connection and make later requests hang
in the Workers runtime. The MCP `handler` stays at module scope only for
`handler.notify`.

### OAuth flow

Better Auth is both the authorization server and the resource server for this
step:

- `/api/auth/*` and `/.well-known/*` go to `auth.handler`.
- The MCP plugin supplies the protected-resource metadata and OAuth endpoints.
- `/sign-in`, `/sign-up` and `/consent` are small HTML pages owned by the Worker.
  The sign-in page forwards the signed OAuth query string unchanged.
- The consent endpoint returns `{ url }` as JSON, so the consent page calls
  `fetch` and then navigates the browser to that URL.

### Personal company

After sign-in, the Worker looks up the user's organizations. If there are none,
it creates a personal company and makes it active. If there are companies but
none is active, it sets the first one active. The active company is put into the
token as `org_id` by the MCP plugin's `customAccessTokenClaims`.

### Tenant isolation

The company and user are read only from the verified token. No tool takes an
`orgId` or `userId` argument. On every request the server re-checks the `member`
table for `(userId, orgId)`, so removing or demoting a user takes effect on the
next call. Notes are keyed by both IDs, so two users in the same company still
cannot read each other's notes.

### Client registration

This step uses Dynamic Client Registration as the portable fallback:
`allowDynamicClientRegistration: true` and
`allowUnauthenticatedClientRegistration: true`.

Client ID Metadata Documents (CIMD) are the preferred registration method in
MCP 2026-07-28, but implementing CIMD securely on Workers needs an injected
transport that can pin DNS and outbound addresses. That transport is not
portable in the Workers runtime, so CIMD is documented as a tradeoff rather than
half-implemented here.

## Testing notes

The tests mint real Better Auth access tokens with `auth.api.signJWT` and call
the Worker through `SELF`. Two details matter for the 2026-07-28 MCP path:

- The token issuer is `auth.$context.baseURL`, which is
  `https://example.com/api/auth`, not just the origin.
- A modern MCP request must send `MCP-Protocol-Version`, `Mcp-Method`,
  `Mcp-Name` where applicable, and a `_meta` envelope containing
  `io.modelcontextprotocol/protocolVersion` and
  `io.modelcontextprotocol/clientCapabilities`.

The tests cover:

- unauthenticated 401 and discovery metadata
- valid owner and member tokens
- a token for a company the user no longer belongs to
- note create, list and read
- same-company user isolation and cross-company isolation
- owner/admin versus member access to `list_company_members`
- delete and recoverable not-found errors
- 20 concurrent note writes
- invalid note IDs
- resources and prompts

Local results:

- `npm run typecheck` passes (`wrangler types && tsc`).
- `npm test` passes: 16 tests.
- `npx wrangler deploy --dry-run` passes.

## Before deploying

1. Create the D1 database:

   ```bash
   npx wrangler d1 create learn-mcp-auth-db
   ```

2. Copy the returned `database_id` into `wrangler.jsonc`, replacing
   `REPLACE_WITH_YOUR_D1_DATABASE_ID`.

3. Set the auth secret. BETTER_AUTH_URL is set to the deployed origin in wrangler.jsonc
   the origin from each request, or set it to the deployed URL.

   ```bash
   npx wrangler secret put BETTER_AUTH_SECRET
   ```

4. Apply the auth migration to the remote D1 database:

   ```bash
   npx wrangler d1 migrations apply learn-mcp-auth-db --remote
   ```

5. Deploy:

   ```bash
   npm run deploy
   ```

After deploying, put the live `/mcp` URL on the first line of this file.

## Testing in the clients

### claude.ai / Claude Desktop

1. Add the connector with the deployed `/mcp` URL.
2. Complete the Better Auth sign-in and consent screens.
3. Ask for `list_notes` and create a note.
4. As an owner or admin, call `list_company_members`.
5. Confirm that a second user in the same company cannot read the first user's
   note.

### ChatGPT (custom MCP server / Plugins)

Repeat the same flow. ChatGPT uses the same OAuth discovery and sign-in. Record
what its connector UI shows in `chatgpt.png`.

### MCP Inspector (fallback)

Use the Inspector against the deployed `/mcp` URL only if a client does not
surface the OAuth flow as expected.

## Security review

- Tokens are verified locally with Better Auth's JWT plugin and the JWKS stored
  in D1.
- The company and user come from the verified token, never from tool input.
- Membership and role are re-read from D1 on every request.
- Notes are tenant- and user-scoped in KV.
- Admin tools fail closed for members.
- Secrets stay in `.dev.vars` or Wrangler secrets; only
  `.dev.vars.example` is committed.
- Destructive tools will need elicitation confirmation in step 16; this step
  keeps the tool annotations honest but does not add confirmations yet.

## Optional SSO and Enterprise-Managed Authorization

SSO was not added because it needs a test identity provider (Okta or Microsoft
Entra ID). The `@better-auth/sso` plugin can be added later without changing the
tenant or role checks in this server.

Enterprise-Managed Authorization is different from SSO. SSO proves who a person
is; Enterprise-Managed Authorization lets a company's identity provider issue an
ID-JAG that the auth server trades for a normal token, so an admin authorizes
employees without each person clicking consent. Accepting an ID-JAG would mean
checking the identity provider's published keys, issuer, audience and expiry,
mapping its subject and email to a user and company, and then issuing our own
token. Better Auth support for that flow still needs checking before building
it.

## Hardening done after first deploy

- Reject cross-origin (or missing Origin) POSTs to /sign-in and /sign-up with 403
- Auth pages send `frame-ancestors 'none'` and `X-Frame-Options: DENY`
- Consent page shows the redirect host and mentions member-list access
- Fixed a script syntax error on the consent page

## Deploy problem and fix

Deploy failed with `ZodLazy is not a constructor` although local tests passed.
Reproduced with `wrangler dev`; fixed by importing from `zod/v4`.

## Known limitations (planned hardening)

- No rate limit on /sign-in and /sign-up
- Open dynamic client registration; CIMD is preferred in MCP 2026-07-28 but is not enabled yet; support on Workers still needs checking.
- No email verification
- No company picker (one personal company assumed)
- resourcesChanged notification is not tenant-scoped
- No automated tests yet for the CSRF check and frame headers
- Malformed sign-in/sign-up bodies return 500 instead of 400

## Submission checklist

- [ ] Fork synced with the bootcamp repo
- [ ] All code is in `step-04-auth/` and pushed
- [ ] No secrets committed (`.dev.vars.example` only)
- [ ] D1 database created and migration applied
- [ ] Worker deployed and `/mcp` works
- [ ] Works in claude.ai or Claude Desktop
- [ ] Works in ChatGPT
- [ ] `claude.png` and `chatgpt.png` show sign-in and own notes
- [ ] This file starts with the live `/mcp` URL
- [ ] Project defence recorded and linked here
- [ ] Committed, tagged `step-04-done`, and pushed
- [ ] Submitted through the form
