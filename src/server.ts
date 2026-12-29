import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { APP_NAME, APP_VERSION } from "./config.js";
import { ALL_GROUPS, type RegisterOptions, registerGroups, registerPrompts } from "./mcp/index.js";
import { registerOnboardingTool } from "./onboarding.js";
import { type Context, createContext } from "./tools.js";

/** Set to 1 to also list the tool names used before 0.2.0 (jita_prices, pi_expiring ...) for one more release. */
export const LEGACY_ENV = "EVE_WINGMAN_LEGACY_TOOLS";

const legacyFromEnv = () => /^(1|true|yes)$/i.test(process.env[LEGACY_ENV] ?? "");

/**
 * The MCP server: tools are declared in ./mcp/groups, prompts in ./mcp/prompts.
 * Everything is read-only. serveStdio() adds `setup` (./onboarding), which writes only the local config file.
 */
export function buildServer(ctx: Context = createContext(), opts: RegisterOptions = { legacy: legacyFromEnv() }): McpServer {
  const server = new McpServer(
    { name: APP_NAME, version: APP_VERSION },
    {
      instructions:
        "Timestamps: every UTC time field (expiry_time, finish_date, end_date, issued, expires, last_update, date_issued ...) has a twin with a _local suffix in the user's time zone, named by the top-level timezone field. Quote the _local times to the user. Setup: when the user wants to set up, connect or log in, or a tool reports that nothing is set up or no character is logged in, call the setup tool and guide the user through its next_step.",
    },
  );
  registerGroups(server, ctx, ALL_GROUPS, opts);
  registerPrompts(server);
  return server;
}

export async function serveStdio(): Promise<void> {
  const ctx = createContext();
  const server = buildServer(ctx);
  // Not a game data tool, so it is added here and not in buildServer(): first-run setup, login and dashboard.
  registerOnboardingTool(server, ctx);
  await server.connect(new StdioServerTransport());
  const shutdown = async () => {
    await ctx.names.flush();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);
  console.error(`${APP_NAME} ${APP_VERSION} running on stdio`);
}
