import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Build a fresh MCP server for each request. Nothing that belongs to a request
// is stored in module scope, so concurrent callers can never see each other's data.
function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for a person, by name.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .max(100)
          .describe("The name of the person to greet."),
      }),
    },
    async ({ name }) => ({
      content: [
        { type: "text", text: `Hello, ${name}! Welcome to Stockroom.` },
      ],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time, optionally in a specific IANA time zone.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .optional()
          .describe(
            "An IANA time zone such as 'Asia/Karachi' or 'Europe/London'. Defaults to UTC.",
          ),
      }),
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: tz,
        }).format(new Date());
        return {
          content: [{ type: "text", text: `It is ${formatted} (${tz}).` }],
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone: ${tz}. Use an IANA time zone like 'Asia/Karachi'.`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// The stateless handler is created once. Per request it calls createServer(),
// which builds a new MCP server and registers the tools. No protocol session
// is kept, so any Worker instance can answer any request.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
