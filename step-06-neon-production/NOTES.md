Live `/mcp` URL: https://learn-mcp-step-06.learn-mcp.workers.dev/mcp

# Step 06 - Production Data Tools on Neon (Hyperdrive, RLS, writes)

## What changed from step 05

- Renamed Worker to `learn-mcp-step-06` and copied the step 05 server into this folder.
- Replaced the Neon's `@neondatabase/serverless` HTTP driver with `pg` (`node-postgres`) and a Cloudflare Hyperdrive binding (`HYPERDRIVE`). In production the app connects through Hyperdrive (pooled connections near Neon). Local development can point `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` at the dev branch.
- Hyperdrive is configured with caching **disabled** in the intended `wrangler hyperdrive create ... --caching-disabled` command, because a cached response could be returned without the correct tenant context (lesson 19.9).
- `src/db.ts`:
  - `query()` for system lookups outside tenant context (no tool currently uses it; `describe_schema` also goes through `forTenant`).
  - `forTenant(orgId, fn)` opens a transaction, runs `SELECT set_config('app.tenant_id', $1, true)` (local to the transaction), runs queries, then commits; rolls back on error. `set_config(..., true)` means the setting never leaks to the next request on a pooled connection.
- Migrations/scripts moved from `@neondatabase/serverless` to `pg` (owner connection via `MIGRATION_CONNECTION_STRING`). Added `npm run db:role` to set a password for the least-privilege `stockroom_connector` role (needs `CONNECTOR_PASSWORD`).
- New migration `db/migrations/0005_row_level_security.sql`:
  - Creates `stockroom_connector` (NOLOGIN initially), grants table/sequence privileges on `public` and `staging`, revokes `TRUNCATE` from that role and from `PUBLIC`.
  - `ENABLE` + `FORCE ROW LEVEL SECURITY` on `customers`, `categories`, `products`, `orders`, `order_items`, `staging.flat_sales`.
  - Per-table policy: `USING (org_id = current_setting('app.tenant_id', true))` and the same `WITH CHECK`; if no setting is set, `current_setting(..., true)` is null so policies fail closed (no rows).
- New tools: `list_orders` (cursor pagination, filters: `from`, `to`, `customer`, `product`), `get_sales_summary` (`group_by` month|product|customer, uses existing reviewed SQL), `create_order` (validates input, ensures one product per line, sets date guard `>= 2025-01-01`, inserts in a transaction and copies catalog price via `INSERT ... SELECT ... JOIN products ...`, returns the created order).
- `describe_schema`, `answer_business_question`, and `compare_designs` now run inside `forTenant(principal.orgId, ...)`.
- Seed script (`npm run db:seed`) now reads/writes using `pg` and the connector connection string (`CONNECTOR_CONNECTION_STRING`) with `set_config` per transaction (RLS is enforced for the connector).
- Data matrix: `npm run db:matrix` (`scripts/data-matrix.mjs`) is a **database-level** check. It connects as `stockroom_connector`, sets one company per transaction, and tries every business table. It checks cross-tenant reads/writes, the connected role (`stockroom_connector`, no `BYPASSRLS`, no superuser), no `SECURITY DEFINER` functions in `public`/`staging`, no unsafe views/materialized views that bypass invoker rules (style check), no `TRUNCATE` privilege for the connector, and that guessed IDs do not leak rows. It **does not call the app's tools**, so it cannot catch a missing `WHERE` in `src/queries.ts` or a query moved outside `forTenant` in `src/index.ts`. See "Lesson 19.12" below for which planted bugs it does and does not catch.
- Unit tests (`npm test`) replace `pg` with `test/pg-mock.ts` through a Vite alias in `vitest.config.ts`. The mock answers the exact SQL the tools run, records the tenant set by `forTenant`, and returns no rows when a query asks for another `test-org-*` company. No `TEST_QUERY_RESULTS` binding or fake result map remains in `src/db.ts` or the Worker config.
- Real-database test (`npm run test:real-db`) runs the Worker against the dev branch when `REAL_ORG_ID` and `.dev.vars` (or `REAL_DB_CONNECTION_STRING`) are present. It calls every tool as that company, creates one order, and deletes it again. Without those values it is skipped.

## Neon branches

- `step-06` (production): used by Hyperdrive and the deployed Worker.
- `dev-06` (child of step-06): used by local scripts and tests through `.dev.vars`.

## Roles (owner vs connector)

- **Owner role** (runs migrations): connection string in `MIGRATION_CONNECTION_STRING` (from `.dev.vars` for local). Used by `npm run db:migrate`.
- **Connector role** (`stockroom_connector`): least privilege, **no** schema changes, **no** `BYPASSRLS`, cannot `TRUNCATE`. Created/privileged in `0005_row_level_security.sql`; password set with `npm run db:role` using `CONNECTOR_PASSWORD`. This is the role the Worker uses through Hyperdrive.

## Hyperdrive setup (manual Cloudflare steps)

1. In Cloudflare dashboard or CLI, create a Hyperdrive config for the Neon **step-06 (production-like) branch** connection string of the `stockroom_connector` role. The deployed Worker uses this branch.

   ```bash
   npx wrangler hyperdrive create learn-mcp-step-06 --caching-disabled --connection-string="postgresql://stockroom_connector:<password>@<host>/neondb?sslmode=require"
   ```

2. Put the returned `id` into `wrangler.jsonc` under `hyperdrive` (replacing the placeholder).

3. `npm run test:real-db` uses `CONNECTOR_CONNECTION_STRING` from `.dev.vars`, which must point to the dev branch so tests never write to step-06.

4. In production, set secrets/bindings as needed (the Hyperdrive binding is the routing path in Workers). Also ensure `BETTER_AUTH_SECRET` and any auth secrets are set via `wrangler secret put` as in earlier steps.

## Commands

From `step-06-neon-production/`:

```bash
npm install
npm run typecheck
npm test
REAL_ORG_ID=<your-org-id> npm run test:real-db  # optional; uses .dev.vars and the dev branch
npm run db:migrate        # uses MIGRATION_CONNECTION_STRING (owner)
npm run db:role           # uses MIGRATION_CONNECTION_STRING + CONNECTOR_PASSWORD
npm run db:seed -- <orgId> # uses CONNECTOR_CONNECTION_STRING; seeds target org from demo-stockroom
npm run db:matrix         # uses CONNECTOR_CONNECTION_STRING; run after migrations+role+seed demo data as needed
npm run deploy
```

## Lesson 19.12: planted bugs

Each bug was planted, seen to fail, then restored.

| Planted bug | Caught by |
|---|---|
| orders policy `WITH CHECK (true)` | `npm run db:matrix` |
| `list_orders` SQL without `org_id = $1` | `npm test` (`test/tenant-sql.test.ts`, static check) |
| `list_orders` query outside `forTenant` | `npm test` (`test/stateless.test.ts`, pg mock) |

Limits: only the first is caught by the data matrix script, which never calls the tools. The static check needs just one `org_id = $1` per query, so it does not prove every subquery is filtered.

## Verification

- [x] `npm run typecheck` and `npm test` (35 tests) pass
- [x] `npm run test:real-db` passes on the dev branch
- [x] `0005_row_level_security.sql` applied and connector role set on dev-06 and step-06
- [x] `npm run db:matrix` passes on dev-06 and step-06
- [x] Hyperdrive (caching disabled) bound to the step-06 branch
- [x] Three planted bugs caught (see above)
- [x] Deployed; unauthenticated `/mcp` returns 401
- [x] Tested in Claude (`claude.png`) and ChatGPT (`chatgpt.png`)

## Notes / caveats

- `forTenant` uses a new `pg.Client` per call (simple and clear). Production tuning (pooling strategy, timeouts) can be added later; Hyperdrive reduces connection pressure.
- Tool errors never expose raw DB errors to the model.
- The matrix script cleans up the two temporary orgs it creates (`matrix-a-*`, `matrix-b-*`).


## pg-cloudflare close error

pg-cloudflare emits "This socket has been closed" after client.end() (node-postgres #3805). createClient() attaches an error listener that logs it; failed queries still reject.

## Known limitations
- `create_order` has no idempotency key, so a retried call can create a duplicate order.
- List results have no server-side page total; a model adding rows itself can get the sum wrong.