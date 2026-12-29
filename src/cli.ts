#!/usr/bin/env node
import path from "node:path";
import { promises as fs } from "node:fs";
import { login, logout, openBrowser } from "./auth.js";
import { type AppConfig, DEFAULT_CALLBACK_PORT, PROFILES, PROFILE_SCOPES, type Profile, configDir, configResolution, loadConfig, missingScopes, resolveProfile, saveConfig } from "./config.js";
import { MAX_COMMITMENT_ITEMS, parseCommitmentItems, piCommitment } from "./commitment.js";
import { DEFAULT_DASHBOARD_PORT, startDashboard } from "./dashboard.js";
import { DEFAULT_ALERT_HOURS, appendLog, logPath, runNotify, statePath } from "./notify.js";
import { DEFAULT_EVERY_MINUTES, DEFAULT_RADAR_EVERY_MINUTES, RADAR_TASK_NAME, TASK_NAME, installRadarTask, installTask, radarTaskStatus, removeRadarTask, removeTask, runsFromNpxCache, taskStatus } from "./notifyTask.js";
import { runWizard, saveSetup, terminalIo } from "./onboarding.js";
import { DEFAULT_JUMPS, MAX_WATCH, editWatch, radarLogPath, radarSettings, radarStatePath, resolveWatched, runRadar } from "./radar.js";
import { serveStdio } from "./server.js";
import { loadRefreshToken } from "./tokenStore.js";
import { createContext } from "./tools.js";

const HELP = `eve-wingman — local MCP server for EVE Online ESI

Usage:
  eve-wingman                         In a terminal: guided setup, then the dashboard.
                                  Started by an AI client (no terminal): the MCP server on stdio
  eve-wingman serve                   Always the MCP server on stdio
  eve-wingman setup                   Guided setup: EVE application, characters, dashboard
  eve-wingman setup [--client-id <id>] [--port <port>] [--profile pi|full]
                                  Save your EVE SSO application's client ID and what logins ask for:
                                  pi = planets only, full = all tools
  eve-wingman login                   Log in one character (run once per character)
  eve-wingman list                    Show logged-in characters
  eve-wingman logout <character>      Remove a character and its keychain entry
  eve-wingman notify [--hours <h>] [--dry-run] [--log]
                                  Windows toast for PI extractors ending within <h> hours
                                  (default ${DEFAULT_ALERT_HOURS}) or already ended; each program once
  eve-wingman notify-task install [--every <min>] [--hours <h>]
                                  Run notify every <min> minutes (default ${DEFAULT_EVERY_MINUTES}) via Task Scheduler
  eve-wingman notify-task remove | status
  eve-wingman radar [--dry-run] [--log]
                                  Kill radar: Windows toast for new kills by watched groups within
                                  reach of your characters (positions from the game's Local chat
                                  logs), kills in their own system, and chat lines with a keyword
  eve-wingman radar set [--watch <name>]... [--add-watch <name>]... [--remove-watch <name>]...
                        [--keyword <word>]... [--jumps <n>] [--local-kills on|off] [--chatlogs <dir>]
                                  Save radar settings. --watch / --keyword replace the saved list
                                  (repeat the flag; "" clears it); --add-watch / --remove-watch change
                                  it one name at a time (--add-watch checks that the name exists).
                                  A kill by a pilot watched by name leads the notification.
                                  At most ${MAX_WATCH} names. Default ${DEFAULT_JUMPS} jumps
  eve-wingman radar show              Saved radar settings and where your characters are
  eve-wingman radar-task install [--every <min>]
                                  Run radar every <min> minutes (default ${DEFAULT_RADAR_EVERY_MINUTES}) via Task Scheduler
  eve-wingman radar-task remove | status
  eve-wingman commitment set --item "<name>=<quantity>"... [--to <buyer>] [--exclude <character>]...
                              [--label <text>]
                                  Save what you deliver every week (at most ${MAX_COMMITMENT_ITEMS} items). --to counts only
                                  contracts with that party; --exclude leaves a character's stock out.
                                  The dashboard's PI tab then shows this week's progress
  eve-wingman commitment show | clear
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

/** Every value given for a repeated flag; undefined when the flag is absent. */
function argList(args: string[], flag: string): string[] | undefined {
  const out: string[] = [];
  let seen = false;
  args.forEach((a, i) => {
    if (a !== flag) return;
    seen = true;
    const v = args[i + 1]?.trim();
    if (v) out.push(v);
  });
  return seen ? out : undefined;
}

async function radar(rest: string[]) {
  const [sub] = rest;
  if (sub === "set") {
    const cfg = await loadConfig();
    const next = { ...cfg.radar };
    const watch = argList(rest, "--watch");
    const keywords = argList(rest, "--keyword");
    if (watch) {
      if (watch.length > MAX_WATCH) throw new Error(`At most ${MAX_WATCH} watched names`);
      next.watch = watch;
    }
    const add = argList(rest, "--add-watch") ?? [];
    const remove = argList(rest, "--remove-watch") ?? [];
    if (add.length || remove.length) {
      // Checked against ESI so a typo fails here, not silently on every later run.
      const ctx = createContext();
      const exact = await Promise.all(add.map(async (n) => (await resolveWatched(ctx, n)).name));
      next.watch = editWatch(next.watch ?? [], exact, remove);
    }
    if (keywords) next.keywords = keywords;
    const jumps = arg(rest, "--jumps");
    if (jumps !== undefined) {
      if (!Number.isInteger(+jumps) || +jumps < 0 || +jumps > 30) throw new Error("--jumps must be an integer 0-30");
      next.jumps = +jumps;
    }
    const local = arg(rest, "--local-kills");
    if (local !== undefined) {
      if (local !== "on" && local !== "off") throw new Error("--local-kills must be on or off");
      next.localKills = local === "on";
    }
    const dir = arg(rest, "--chatlogs");
    if (dir !== undefined) next.chatlogs = dir || undefined;
    if (!watch && !add.length && !remove.length && !keywords && jumps === undefined && local === undefined && dir === undefined) {
      throw new Error("Usage: eve-wingman radar set [--watch <name>]... [--add-watch <name>]... [--remove-watch <name>]... [--keyword <word>]... [--jumps <n>] [--local-kills on|off] [--chatlogs <dir>]");
    }
    await saveConfig({ ...cfg, radar: next });
  }
  const settings = radarSettings(await loadConfig());
  if (sub === "set" || sub === "show") {
    console.log(
      [
        `Watching: ${settings.watch.join(", ") || "(nobody)"}`,
        `Chat keywords: ${settings.keywords.join(", ") || "(none)"}`,
        `Reach: ${settings.jumps} jumps; kills in your own system: ${settings.localKills ? "on" : "off"}`,
        `Chat logs: ${settings.chatlogs ?? "(default folder)"}`,
      ].join("\n"),
    );
    if (sub === "set") return;
  }
  const toLog = rest.includes("--log");
  try {
    const r = await runRadar(createContext(), { settings, dryRun: sub === "show" || rest.includes("--dry-run") });
    const where = r.positions.map((p) => `${p.character} in ${p.system}${p.known_system ? "" : " (unknown system)"}`).join(", ") || "no character seen in the chat logs";
    const summary = `${r.kills.length} new kill(s), ${r.chat.length} new chat line(s), ${r.errors.length} error(s)${r.dry_run ? " [dry run]" : ""} | ${where}`;
    const errors = r.errors.length ? ` | errors: ${r.errors.join("; ")}` : "";
    if (toLog) await appendLog(summary + errors + (r.message ? ` | ${r.message.title} | ${r.message.body.join(" / ")}` : ""), radarLogPath());
    else {
      console.log(sub === "show" ? `Characters: ${where}` : summary);
      for (const e of r.errors) console.log(`  error: ${e}`);
      if (r.message) console.log(`\n${r.message.title}\n${r.message.body.map((l) => `  ${l}`).join("\n")}`);
      if (!r.dry_run) console.log(`\nState: ${radarStatePath()}`);
    }
  } catch (err) {
    if (toLog) await appendLog(`ERROR ${(err as Error).message ?? err}`, radarLogPath());
    throw err;
  }
}

async function commitment(rest: string[]) {
  const [sub] = rest;
  const cfg = await loadConfig();
  if (sub === "clear") {
    const { commitment: _gone, ...kept } = cfg;
    await saveConfig(kept);
    console.log("Commitment cleared.");
    return;
  }
  if (sub === "set") {
    const items = parseCommitmentItems(argList(rest, "--item") ?? []);
    if (!items.length) throw new Error('Usage: eve-wingman commitment set --item "<name>=<quantity>"... [--to <buyer>] [--exclude <character>]... [--label <text>]');
    // Checked against ESI so a typo fails here; the saved name is the exact one.
    const ctx = createContext();
    const found = await ctx.names.typeIds(items.map((i) => i.item));
    const unknown = items.filter((i) => !found.get(i.item)).map((i) => i.item);
    if (unknown.length) throw new Error(`No item named: ${unknown.join(", ")} (names must be exact)`);
    const exclude = argList(rest, "--exclude") ?? [];
    const strangers = exclude.filter((n) => !cfg.characters.some((c) => c.name.toLowerCase() === n.toLowerCase()));
    if (strangers.length) throw new Error(`--exclude: not a logged-in character: ${strangers.join(", ")}`);
    const to = arg(rest, "--to")?.trim();
    const label = arg(rest, "--label")?.trim();
    cfg.commitment = {
      ...(label && { label }),
      ...(to && { to }),
      ...(exclude.length > 0 && { exclude }),
      items: items.map((i) => ({ item: found.get(i.item)!.name, quantity: i.quantity })),
    };
    await saveConfig(cfg);
  } else if (sub !== "show") throw new Error("Usage: eve-wingman commitment set ... | show | clear");
  const c = cfg.commitment;
  if (!c?.items?.length) return console.log("No commitment saved.");
  console.log(
    [
      `Weekly commitment${c.label ? ` "${c.label}"` : ""}${c.to ? ` to ${c.to}` : ""}${c.exclude?.length ? ` (without ${c.exclude.join(", ")})` : ""}:`,
      ...c.items.map((i) => `  ${i.item}: ${i.quantity.toLocaleString("en-US")}`),
    ].join("\n"),
  );
  if (sub !== "show") return;
  const r = await piCommitment(createContext(), c);
  if (!r.configured) return;
  console.log(`\nThis week (ends ${r.week_end_local}, ${r.hours_left} h left):`);
  for (const i of r.items) {
    if (!("have" in i)) console.log(`  ${i.item}: unknown item`);
    else console.log(`  ${i.item}: ${i.status}; delivered ${i.delivered}, in contract ${i.in_contract}, hangar ${i.in_hangar}, planets ${i.on_planets} (week end ${i.on_planets_week_end}); missing ${i.missing_projected}`);
  }
  for (const e of r.errors ?? []) console.log(`  error (${e.source}${e.character ? `, ${e.character}` : ""}): ${e.error}`);
}

/** The scheduled task runs this copy of cli.js by its full path; npx keeps its copy in a cache it may clear. */
function npxNote() {
  if (runsFromNpxCache()) {
    console.log("\nNote: this was started with npx, whose copy of EVE Wingman can be cleared or replaced. For a task that keeps working, run `npm install -g eve-wingman` and then `eve-wingman " + process.argv.slice(2).join(" ") + "` again.");
  }
}

/** Guided setup in the terminal; ends in the running dashboard when the user wants it. */
async function wizard() {
  const io = terminalIo();
  let running = false;
  try {
    running = await runWizard({ ask: io.ask, print: io.print, open: openBrowser, login: () => login(), dashboard: () => dashboard([]) });
  } finally {
    io.close();
  }
  if (!running) process.exit(0);
}

function arg(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case undefined:
      // AI clients start the server through pipes; only a person typing the command has a terminal on both ends.
      if (process.stdin.isTTY && process.stdout.isTTY) return wizard();
      return serveStdio();
    case "serve":
      return serveStdio();
    case "setup": {
      if (!rest.length && process.stdin.isTTY && process.stdout.isTTY) return wizard();
      const clientId = arg(rest, "--client-id");
      const port = arg(rest, "--port");
      const profile = arg(rest, "--profile") as Profile | undefined;
      if (rest.includes("--profile") && !PROFILES.includes(profile as Profile)) throw new Error(`--profile must be ${PROFILES.join(" or ")}`);
      if (!clientId && !profile) throw new Error("Usage: eve-wingman setup [--client-id <id>] [--port <port>] [--profile pi|full]");
      if (port !== undefined && !(Number.isInteger(+port) && +port >= 1 && +port <= 65535)) throw new Error("--port must be an integer 1-65535");
      const cfg = await saveSetup({ clientId, profile, port: port !== undefined ? Number(port) : undefined });
      console.log(`Profile: ${cfg.profile}. Logins ask for: ${PROFILE_SCOPES[cfg.profile!].join(" ")}`);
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
        npxNote();
      } else if (sub === "remove") {
        const r = await removeTask();
        console.log(r.removed ? `Removed "${TASK_NAME}".` : `"${TASK_NAME}" was not installed.`);
      } else if (sub === "status") {
        console.log(taskStatus());
      } else throw new Error("Usage: eve-wingman notify-task install [--every <min>] [--hours <h>] | remove | status");
      return;
    }
    case "radar":
      return radar(rest);
    case "commitment":
      return commitment(rest);
    case "radar-task": {
      const [sub] = rest;
      if (sub === "install") {
        const every = arg(rest, "--every") !== undefined ? Number(arg(rest, "--every")) : DEFAULT_RADAR_EVERY_MINUTES;
        const r = await installRadarTask(every);
        console.log(`Installed "${r.task}": every ${r.every_minutes} min.\nConfig dir used by the task: ${r.config_dir}\nLauncher: ${r.launcher}\nLog: ${path.join(r.config_dir, path.basename(radarLogPath()))}`);
        npxNote();
      } else if (sub === "remove") {
        const r = await removeRadarTask();
        console.log(r.removed ? `Removed "${RADAR_TASK_NAME}".` : `"${RADAR_TASK_NAME}" was not installed.`);
      } else if (sub === "status") {
        console.log(radarTaskStatus());
      } else throw new Error("Usage: eve-wingman radar-task install [--every <min>] | remove | status");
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
