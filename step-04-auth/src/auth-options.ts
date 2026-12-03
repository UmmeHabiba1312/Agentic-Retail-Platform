import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";

type AuthDatabase = NonNullable<BetterAuthOptions["database"]>;

type AuthOptionsInput = {
  database: AuthDatabase;
  baseURL: string;
  secret: string;
};

// Keep the Better Auth configuration free of Cloudflare imports so the
// auth CLI can reuse it with node:sqlite when generating the D1 migration.
export function createAuthOptions({
  database,
  baseURL,
  secret,
}: AuthOptionsInput) {
  return {
    appName: "Stockroom MCP",
    baseURL,
    secret,
    database,
    trustedOrigins: [baseURL],
    emailAndPassword: {
      enabled: true,
    },
    // The OAuth provider serves its own token endpoint through the MCP plugin.
    disabledPaths: ["/token"],
    plugins: [
      // Disable the JWT header so the MCP plugin's access token is the one
      // clients receive, not a session JWT.
      jwt({ disableSettingJwtHeader: true }),
      organization(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`,
        // The MCP plugin uses DCR as the portable fallback for clients that
        // cannot use Client ID Metadata Documents on Workers.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        postLogin: {
          // Every user gets one personal company during sign-in, so there is
          // nothing to choose after login. The page is still required by the
          // plugin's type, but shouldRedirect keeps it from being shown.
          page: "/select-organization",
          shouldRedirect: () => false,
          consentReferenceId: ({ session }) =>
            typeof session.activeOrganizationId === "string"
              ? session.activeOrganizationId
              : undefined,
        },
        customAccessTokenClaims: ({ referenceId }) =>
          referenceId ? { org_id: referenceId } : {},
      }),
    ],
  } satisfies BetterAuthOptions;
}
