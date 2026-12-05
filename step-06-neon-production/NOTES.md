Live `/mcp` URL: <!-- set after `npm run deploy` -->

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

## Neon branches (one per step, as per bootcamp rules)

From step 6 onward the intended workflow is: **use your step-06 branch** as the production-like branch for this step, **create a dev branch from it** for local work, and point Hyperdrive + `.dev.vars` at the dev branch for `wrangler dev`. Earlier steps keep their own branches live.

Record the exact branch names/URLs in this section once created (do not commit secrets).

## Roles (owner vs connector)

- **Owner role** (runs migrations): connection string in `MIGRATION_CONNECTION_STRING` (from `.dev.vars` for local). Used by `npm run db:migrate`.
- **Connector role** (`stockroom_connector`): least privilege, **no** schema changes, **no** `BYPASSRLS`, cannot `TRUNCATE`. Created/privileged in `0005_row_level_security.sql`; password set with `npm run db:role` using `CONNECTOR_PASSWORD`. This is the role the Worker uses through Hyperdrive.

## Hyperdrive setup (manual Cloudflare steps)

1. In Cloudflare dashboard or CLI, create a Hyperdrive config for the Neon **step-06 (production-like) branch** connection string of the `stockroom_connector` role. The deployed Worker uses this branch.

   ```bash
   npx wrangler hyperdrive create learn-mcp-step-06 --caching-disabled --connection-string="postgresql://stockroom_connector:<password>@<host>/neondb?sslmode=require"
   ```

2. Put the returned `id` into `wrangler.jsonc` under `hyperdrive` (replacing the placeholder).

3. For local `wrangler dev` and `npm run test:real-db`, set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.dev.vars` to the **dev branch** connector connection string, so local experiments never write to the step-06 branch.

4. In production, set secrets/bindings as needed (the Hyperdrive binding is the routing path in Workers). Also ensure `BETTER_AUTH_SECRET` and any auth secrets are set via `wrangler secret put` as in earlier steps.

Note: I did not create the Hyperdrive config or Neon branches in this repo; those are external Cloudflare/Neon actions you must complete.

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

## Lesson 19.12: which planted bug is caught, and by what

`npm run db:matrix` is a database-level test. It connects as `stockroom_connector`, sets one company per transaction, and runs its own SQL against every business table. It never invokes the MCP tools, so it can prove the schema and policies are sound but cannot see the application's call sites.

1. **Remove `WHERE org_id = $1` from a query in `src/queries.ts`.** **Not caught** by `npm run db:matrix`, because the matrix runs its own SQL, not the app's query constants. It is also not caught by `npm run test:real-db` as written: that test calls every tool only as company A and does not compare the result with company B. To catch this, add a tool-level cross-tenant test that seeds a row for company B, calls the affected tool as company A, and fails if any company B row appears. (The matrix's own cross-tenant checks would catch the same mistake only if the broken query were copied into `data-matrix.mjs`.)
2. **Drop `WITH CHECK` from one policy in `0005_row_level_security.sql`.** **Caught** by `npm run db:matrix`. Its wrong-company `INSERT` expects SQLSTATE `42501`; without `WITH CHECK` the insert succeeds, so the matrix prints FAIL. The cross-tenant `UPDATE`/`DELETE` checks also fail, because `WITH CHECK` is what rejects a write that changes `org_id`.
3. **Move one query outside `forTenant` in `src/index.ts`.** **Not caught** by `npm run db:matrix`, which cannot see where the app calls a query. It is also not reliably caught by `npm run test:real-db` as written: a business query outside `forTenant` has no `app.tenant_id`, so RLS fails closed and the tool returns an empty result, which the test treats as success. Catch it with a tool-level test that asserts company A still receives its own seeded rows, or by inspecting every `q.query` call to confirm it is inside a `forTenant` callback.

**Bottom line:** of the three planted bugs, only the missing `WITH CHECK` is caught by `npm run db:matrix`. Bugs 1 and 3 need a tool-level cross-tenant test that asserts positive results for the right company as well as the absence of the other company's rows. Do not check the README's "caught each planted bug" box until that test exists or those two bugs are verified by inspection.

## Verification checklist (fill after your deploy)

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
- [ ] `npm run test:real-db` passes for `REAL_ORG_ID` on the dev branch (optional but recommended)
- [ ] Migrations applied to the step-06 branch (and the dev branch) with the owner role; `0005_row_level_security.sql` applied
- [ ] Connector role password set (`db:role`) on both branches; Hyperdrive created for the step-06 branch with caching disabled and bound
- [ ] `db:matrix` passes on a branch that has the schema and test data set up
- [ ] The three planted bugs from lesson 19.12 were tried; the missing `WITH CHECK` was caught, and the other two were verified with a tool-level cross-tenant test or by inspection (see "Lesson 19.12" below)
- [ ] Live `/mcp` URL: <!-- paste here -->
- [ ] Tested in Claude (screenshots noted in PR/notes context as `claude.png`)
- [ ] Tested in ChatGPT (screenshots `chatgpt.png`)

## Notes / caveats

- `forTenant` uses a new `pg.Client` per call (simple and clear). Production tuning (pooling strategy, timeouts) can be added later; Hyperdrive reduces connection pressure.
- Tool errors never expose raw DB errors to the model.
- The matrix script cleans up the two temporary orgs it creates (`matrix-a-*`, `matrix-b-*`).


## Planted bugs (all three caught, then restored)
| Planted bug | Caught by |
|---|---|
| orders policy `WITH CHECK (true)` | `npm run db:matrix` |
| `list_orders` SQL without `org_id = $1` | `test/tenant-sql.test.ts` (static check) |
| query outside `forTenant` | `test/stateless.test.ts` (pg mock) |

Limits: the static check needs only one `org_id = $1` per query, so it does not prove every subquery is filtered. The last two are caught by unit tests, not by the data matrix script.



pg-cloudflare emits "This socket has been closed" after client.end() (node-postgres #3805). createClient() attaches an error listener that logs it; failed queries still reject.