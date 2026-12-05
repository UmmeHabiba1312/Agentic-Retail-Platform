import { betterAuth } from "better-auth";
import { env } from "cloudflare:workers";
import { createAuthOptions } from "./auth-options";

type AuthEnv = Env & {
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
};

// Build the auth instance inside each request. A module-level instance caches
// the D1 connection and can make later requests hang in the Workers runtime.
export function createAuth(request: Request) {
  const runtimeEnv = env as AuthEnv;
  const secret = runtimeEnv.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "BETTER_AUTH_SECRET is not set. Add it to .dev.vars or run `wrangler secret put BETTER_AUTH_SECRET`.",
    );
  }

  const baseURL = runtimeEnv.BETTER_AUTH_URL || new URL(request.url).origin;

  return betterAuth(
    createAuthOptions({
      database: runtimeEnv.DB,
      baseURL,
      secret,
    }),
  );
}

export type Auth = ReturnType<typeof createAuth>;
