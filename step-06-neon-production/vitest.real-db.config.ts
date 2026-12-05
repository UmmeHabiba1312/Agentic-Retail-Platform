import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

function loadDevVars(): Record<string, string> {
  const path = fileURLToPath(new URL("./.dev.vars", import.meta.url).href);
  if (!existsSync(path)) return {};

  const vars: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[match[1]] = value;
  }
  return vars;
}

const devVars = loadDevVars();
const connectionString =
  process.env.REAL_DB_CONNECTION_STRING ?? devVars.CONNECTOR_CONNECTION_STRING;
const realOrgId = process.env.REAL_ORG_ID ?? devVars.REAL_ORG_ID ?? "";
const enabled = Boolean(connectionString && realOrgId);

process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
  connectionString ?? "postgresql://test:test@localhost:5432/test";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            BETTER_AUTH_SECRET: "test-secret-for-vitest-only-0123456789abcdef",
            TEST_MIGRATIONS: migrations,
            REAL_DB_TESTS: enabled ? "1" : "0",
            REAL_ORG_ID: realOrgId,
            REAL_DB_CONNECTION_STRING: connectionString ?? "",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
      include: ["test/real-db.test.ts"],
      testTimeout: 60_000,
    },
  };
});
