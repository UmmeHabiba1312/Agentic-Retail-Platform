import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// The unit tests run against a small `pg` stand-in, so this binding only
// satisfies Miniflare's Hyperdrive setup. The real database is exercised by
// the separate vitest.real-db.config.ts.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
  "postgresql://test:test@localhost:5432/test";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");

  return {
    resolve: {
      alias: {
        pg: fileURLToPath(new URL("./test/pg-mock.ts", import.meta.url).href),
      },
    },
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            BETTER_AUTH_SECRET: "test-secret-for-vitest-only-0123456789abcdef",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
      exclude: ["test/real-db.test.ts", ...(configDefaults.exclude ?? [])],
    },
  };
});
