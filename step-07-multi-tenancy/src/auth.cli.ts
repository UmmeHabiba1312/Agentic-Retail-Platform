import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createAuthOptions } from "./auth-options";

// This file is only used by `npx auth generate` to emit the D1 migration.
// It uses the same plugins as the Worker, but an in-memory SQLite database
// so the CLI never imports cloudflare:workers.
export const auth = betterAuth(
  createAuthOptions({
    database: new DatabaseSync(":memory:"),
    baseURL: "http://localhost:8787",
    secret: "cli-only-secret-at-least-32-characters-long",
  }),
);
