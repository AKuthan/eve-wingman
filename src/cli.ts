#!/usr/bin/env node
import path from "node:path";
import { promises as fs } from "node:fs";
import { spawn } from "node:child_process";
import { login, logout } from "./auth.js";
import { type AppConfig, DEFAULT_CALLBACK_PORT, PROFILES, PROFILE_SCOPES, type Profile, configDir, configResolution, loadConfig, missingScopes, resolveProfile, saveConfig } from "./config.js";
import { DEFAULT_DASHBOARD_PORT, startDashboard } from "./dashboard.js";
import { DEFAULT_ALERT_HOURS, appendLog, logPath, runNotify, statePath } from "./notify.js";
import { DEFAULT_EVERY_MINUTES, TASK_NAME, installTask, removeTask, taskStatus } from "./notifyTask.js";
import { serveStdio } from "./server.js";
import { loadRefreshToken } from "./tokenStore.js";
import { createContext } from "./tools.js";

const HELP = `eve-wingman — local MCP server for EVE Online ESI

Usage:
  eve-wingman                         Start the MCP server on stdio (what Claude runs)
  eve-wingman setup [--client-id <id>] [--port <port>] [--profile pi|full]
                                  Save your EVE SSO application's client ID and what logins ask for:
                                  pi = planets only (default for new installations), full = all tools
  eve-wingman login                   Log in one character (run once per character)
  eve-wingman list                    Show logged-in characters
  eve-wingman logout <character>      Remove a character and its keychain entry
  eve-wingman notify [--hours <h>] [--dry-run] [--log]
                                  Windows toast for PI extractors ending within <h> hours
                                  (default ${DEFAULT_ALERT_HOURS}) or already ended; each program once
  eve-wingman notify-task install [--every <min>] [--hours <h>]
                                  Run notify every <min> minutes (default ${DEFAULT_EVERY_MINUTES}) via Task Scheduler
  eve-wingman notify-task remove | status
  eve-wingman dashboard [--port <n>] [--no-open]
                                  Local dashboard at http://127.0.0.1:<n>/ (default ${DEFAULT_DASHBOARD_PORT}):
                                  PI extractors, skill queues, industry jobs, wallets; character login button
  eve-wingman doctor                  Show the config folder in use, other copies, characters, scopes
                                  and whether each has a token in the OS credential store

Config dir: ${configDir()}
Scopes requested:
  pi:   ${PROFILE_SCOPES.pi.join(" ")}
  full: ${PROFILE_SCOPES.full.join(" ")}
Default callback URL: http://localhost:${DEFAULT_CALLBACK_PORT}/callback
`;

async function readConfigAt(dir: string): Promise<AppConfig | string> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dir, "config.json"), "utf8")) as Partial<AppConfig>;
    return { ...raw, characters: raw.characters ?? [] };
  } catch (err: any) {
    return err?.code === "ENOENT" ? "no config.json" : `unreadable: ${err?.message ?? err}`;
  }
}

/** Diagnostics only. Prints whether a token exists, NEVER the token itself. */
async function doctor() {
  const r = configResolution();
  const why = { env: "EVE_WINGMAN_CONFIG_DIR", default: "default location", package: "MSIX package copy (Claude Desktop)" }[r.source];
  const out: string[] = [`Config folder in use: ${r.dir}  [${why}]`];
  if (r.source !== "env") out.push(`Default location:     ${r.defaultDir}`);
  if (r.warning) out.push("", `WARNING: ${r.warning}`);
  const cfg = await readConfigAt(r.dir);
  out.push("");
  if (typeof cfg === "string") out.push(`(${cfg})`);
  else {
    out.push(`Client ID: ${cfg.clientId ? "set" : "not set"}${process.env.EVE_CLIENT_ID ? " (EVE_CLIENT_ID overrides)" : ""}`);
    const profile = resolveProfile(cfg);
    out.push(`Profile: ${profile}${cfg.profile ? "" : " (not saved)"}`);
    out.push(`Characters (${cfg.characters.length}):`);
    for (const c of cfg.characters) {
      // Only presence is reported; the token value is never kept or printed.
      const hasToken = loadRefreshToken(c.id) !== undefined;
      const missing = missingScopes(c, profile);
      out.push(`  ${c.name} (${c.id})  token in credential store: ${hasToken ? "yes" : "NO - run eve-wingman login"}`);
      out.push(`    scopes: ${c.scopes.join(", ") || "(none)"}`);
      if (missing.length) out.push(`    missing scopes: ${missing.join(", ")} - run eve-wingman login again`);
    }
  }
  out.push("");
  if (!r.others.length) out.push("Other config copies: none");
  for (const dir of r.others) {
    const other = await readConfigAt(dir);
    const chars = typeof other === "string" ? other : `characters: ${other.characters.map((c) => `${c.name} (${c.id})`).join(", ") || "none"}`;
    const same = r.identical.includes(dir)
      ? "  identical to the folder in use" +
        (dir === r.defaultDir ? " (run from inside Claude Desktop this is just the virtualized view of it; otherwise a stale duplicate)" : "")
      : "  DIFFERENT from the folder in use";
    out.push(`Other config copy (not used): ${dir}`, `  ${chars}`, same);
  }
  console.log(out.join("\n"));
}

/** Opens the default browser; failures are ignored (the URL is printed anyway). */
function openBrowser(url: string) {
  try {
    const [cmd, args] =
      process.platform === "win32" ? ["cmd", ["/c", "start", '""', url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsVerbatimArguments: process.platform === "win32" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // ignore
  }
}

async function dashboard(args: string[]) {
  const p = arg(args, "--port");
  const port = p !== undefined ? Number(p) : DEFAULT_DASHBOARD_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port must be an integer 1-65535");
  // The log callback is dropped: it would print the authorization URL, which contains `state`.
  const d = await startDashboard({ ctx: createContext(), port, login: (open) => login(() => {}, open), profile: async () => resolveProfile(await loadConfig()) });
  console.log(`EVE Wingman dashboard: ${d.url}  (Ctrl+C to stop)`);
  if (!args.includes("--no-open")) openBrowser(d.url);
  const stop = () => {
    d.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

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
      const profile = arg(rest, "--profile") as Profile | undefined;
      if (rest.includes("--profile") && !PROFILES.includes(profile as Profile)) throw new Error(`--profile must be ${PROFILES.join(" or ")}`);
      if (!clientId && !profile) throw new Error("Usage: eve-wingman setup [--client-id <id>] [--port <port>] [--profile pi|full]");
      const cfg = await loadConfig();
      // Resolved before the client ID is stored: saving one must not turn a new installation into "full".
      cfg.profile = profile ?? resolveProfile(cfg);
      if (clientId) cfg.clientId = clientId;
      if (port) cfg.callbackPort = Number(port);
      await saveConfig(cfg);
      console.log(`Profile: ${cfg.profile}. Logins ask for: ${PROFILE_SCOPES[cfg.profile].join(" ")}`);
      if (cfg.characters.length) console.log("Characters already logged in keep the access they have; log in again to add more.");
      console.log(`Saved. Callback URL to register: http://localhost:${cfg.callbackPort ?? DEFAULT_CALLBACK_PORT}/callback`);
      return;
    }
    case "login": {
      if (resolveProfile(await loadConfig()) === "pi") console.log("EVE calls the permission \"manage planets\"; EVE Wingman only reads your colonies.\n");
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
        const summary = `${r.alerts.length} new extractor alert(s), ${r.storage.length} new storage alert(s), ${r.errors.length} new error(s)${r.dry_run ? " [dry run]" : ""}`;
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
    case "doctor":
      return doctor();
    case "dashboard":
      return dashboard(rest);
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
