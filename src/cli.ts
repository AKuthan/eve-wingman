#!/usr/bin/env node
import { login, logout } from "./auth.js";
import { DEFAULT_CALLBACK_PORT, SCOPES, configDir, loadConfig, saveConfig } from "./config.js";
import { serveStdio } from "./server.js";

const HELP = `eve-wingman — local MCP server for EVE Online ESI

Usage:
  eve-wingman                         Start the MCP server on stdio (what Claude runs)
  eve-wingman setup --client-id <id> [--port <port>]
                                  Save your EVE SSO application's client ID
  eve-wingman login                   Log in one character (run once per character)
  eve-wingman list                    Show logged-in characters
  eve-wingman logout <character>      Remove a character and its keychain entry

Config dir: ${configDir()}
Scopes requested: ${SCOPES.join(" ")}
Default callback URL: http://localhost:${DEFAULT_CALLBACK_PORT}/callback
`;

function arg(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case undefined:
    case "serve":
      return serveStdio();
    case "setup": {
      const clientId = arg(rest, "--client-id");
      const port = arg(rest, "--port");
      if (!clientId) throw new Error("Usage: eve-wingman setup --client-id <id> [--port <port>]");
      const cfg = await loadConfig();
      cfg.clientId = clientId;
      if (port) cfg.callbackPort = Number(port);
      await saveConfig(cfg);
      console.log(`Saved. Callback URL to register: http://localhost:${cfg.callbackPort ?? DEFAULT_CALLBACK_PORT}/callback`);
      return;
    }
    case "login": {
      const c = await login();
      console.log(`Logged in ${c.name} (${c.id}). Refresh token stored in the OS keychain.`);
      return;
    }
    case "list": {
      const { characters } = await loadConfig();
      if (!characters.length) console.log("No characters logged in.");
      for (const c of characters) console.log(`${c.name} (${c.id})  scopes: ${c.scopes.join(", ")}`);
      return;
    }
    case "logout": {
      const name = rest.join(" ").trim().toLowerCase();
      const cfg = await loadConfig();
      const c = cfg.characters.find((x) => x.name.toLowerCase() === name);
      if (!c) throw new Error(`Unknown character "${rest.join(" ")}"`);
      await logout(c);
      console.log(`Removed ${c.name}.`);
      return;
    }
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      throw new Error(`Unknown command "${cmd}".\n\n${HELP}`);
  }
}

main().catch((err) => {
  console.error((err as Error).message ?? err);
  process.exit(1);
});
