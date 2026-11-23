#!/usr/bin/env node
import path from "node:path";
import { login, logout } from "./auth.js";
import { DEFAULT_CALLBACK_PORT, SCOPES, configDir, loadConfig, saveConfig } from "./config.js";
import { DEFAULT_ALERT_HOURS, appendLog, logPath, runNotify, statePath } from "./notify.js";
import { DEFAULT_EVERY_MINUTES, TASK_NAME, installTask, removeTask, taskStatus } from "./notifyTask.js";
import { serveStdio } from "./server.js";
import { createContext } from "./tools.js";

const HELP = `eve-wingman — local MCP server for EVE Online ESI

Usage:
  eve-wingman                         Start the MCP server on stdio (what Claude runs)
  eve-wingman setup --client-id <id> [--port <port>]
                                  Save your EVE SSO application's client ID
  eve-wingman login                   Log in one character (run once per character)
  eve-wingman list                    Show logged-in characters
  eve-wingman logout <character>      Remove a character and its keychain entry
  eve-wingman notify [--hours <h>] [--dry-run] [--log]
                                  Windows toast for PI extractors ending within <h> hours
                                  (default ${DEFAULT_ALERT_HOURS}) or already ended; each program once
  eve-wingman notify-task install [--every <min>] [--hours <h>]
                                  Run notify every <min> minutes (default ${DEFAULT_EVERY_MINUTES}) via Task Scheduler
  eve-wingman notify-task remove | status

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
    case "notify": {
      const hours = arg(rest, "--hours") !== undefined ? Number(arg(rest, "--hours")) : DEFAULT_ALERT_HOURS;
      if (!(hours > 0 && hours <= 72)) throw new Error("--hours must be > 0 and <= 72");
      const toLog = rest.includes("--log");
      try {
        const r = await runNotify(createContext(), { hours, dryRun: rest.includes("--dry-run") });
        const summary = `${r.alerts.length} new extractor alert(s), ${r.errors.length} new error(s)${r.dry_run ? " [dry run]" : ""}`;
        if (toLog) await appendLog(summary + (r.message ? ` | ${r.message.title} | ${r.message.body.join(" / ")}` : ""));
        else {
          console.log(summary);
          if (r.message) console.log(`\n${r.message.title}\n${r.message.body.map((l) => `  ${l}`).join("\n")}`);
          if (!r.dry_run) console.log(`\nState: ${statePath()}`);
        }
      } catch (err) {
        if (toLog) await appendLog(`ERROR ${(err as Error).message ?? err}`);
        throw err;
      }
      return;
    }
    case "notify-task": {
      const [sub] = rest;
      if (sub === "install") {
        const every = arg(rest, "--every") !== undefined ? Number(arg(rest, "--every")) : DEFAULT_EVERY_MINUTES;
        const hours = arg(rest, "--hours") !== undefined ? Number(arg(rest, "--hours")) : DEFAULT_ALERT_HOURS;
        const r = await installTask(every, hours);
        console.log(`Installed "${r.task}": every ${r.every_minutes} min, alerts ${r.hours} h ahead.\nConfig dir used by the task: ${r.config_dir}\nLauncher: ${r.launcher}\nLog: ${path.join(r.config_dir, path.basename(logPath()))}`);
      } else if (sub === "remove") {
        const r = await removeTask();
        console.log(r.removed ? `Removed "${TASK_NAME}".` : `"${TASK_NAME}" was not installed.`);
      } else if (sub === "status") {
        console.log(taskStatus());
      } else throw new Error("Usage: eve-wingman notify-task install [--every <min>] [--hours <h>] | remove | status");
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
