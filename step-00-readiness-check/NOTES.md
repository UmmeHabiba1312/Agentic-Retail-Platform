# Step 00: Readiness Check — Results

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.18.0 |
| npm | 11.16.0 |
| git | 2.53.0.windows.1 |
| Wrangler (`npx`) | 4.170.0 |

Node.js is version 24 or later, so the version requirement is met.

## Seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | Passed on first try. Forked and cloned my fork in GitHub Desktop, read the diff, committed as `step-00: readiness check`, tagged `step-00-done` and pushed. |
| 2. The terminal | Yes | Passed on first try. Read tool versions and set/read back `STOCKROOM_ENV`; a new terminal didn't have it because environment variables are per session. |
| 3. Reading TypeScript | Yes | Passed on first try. Explained the Zod validation failure, why `await` is needed before `fetch`, and the 404 branch. |
| 4. HTTP, JSON and APIs | Yes | Passed on first try. Identified status `200`, `content-type: application/json; charset=utf-8`, `default_branch` `main`, and `404` for a missing repo. |
| 5. SQL basics | Yes | Passed on first try. Predicted one row, `Karachi Foods | 500`, with `WHERE` filtering before `GROUP BY`/`SUM`. |
| 6. Keeping secrets safe | Yes | Passed on first try. Found the `.dev.vars` rules in `.gitignore`; knew `.dev.vars` locally, `wrangler secret put` in production, and rotate a leaked key first. |
| 7. Working with Claude in a Claude project | Yes | Passed. Created the Claude project with the local folder and my GitHub fork, with instructions to never commit or push. |
