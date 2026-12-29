/**
 * Local dashboard: `eve-wingman dashboard`. Game data is read-only; the only actions are starting an EVE SSO
 * login and editing the radar's watch list in the local config file.
 *
 *   GET  /api/summary       PI extractors and storage, the weekly commitment, skill queues, industry jobs, the mining ledger, blueprints, wallets,
 *                           wallet activity, income by source, market orders, contracts, jump clones, in-game notifications, recent losses
 *                           and each character's missing scopes in one JSON
 *   GET  /api/blueprint-cost  build cost and profit of the owned blueprints (?basis=sell|buy); slow, so it is
 *                           loaded apart from the summary and cached longer
 *   GET  /api/market        the item list in ?q= (one item per line) priced at the five trade hubs, with
 *                           its 30-day history in The Forge
 *   GET  /api/radar         where the characters are (Local chat logs) and the recent kills around them; asks
 *                           zKillboard, so it is loaded apart from the summary and cached for two minutes
 *   GET  /api/intel         zKillboard summary of a pilot, corporation or alliance (?kind=entity) or of a solar
 *                           system (?kind=system), named exactly in ?q=
 *   POST /api/radar/watch   adds or removes one name on the radar's watch list (saved in the config file)
 *   GET  /api/health        { ok: true }
 *   POST /api/login         starts an EVE SSO login, or reopens the sign-in page of the one in progress
 *   GET  /api/login/status  state of the last login, plus the CSRF token POST /api/login wants
 *   GET  /*                 static files from web/ (`/` -> web/index.html)
 *
 * Binds to 127.0.0.1 only, rejects foreign Host headers (DNS rebinding), sends no CORS headers and
 * refuses to be framed. Everything is GET/HEAD except POST /api/login and POST /api/radar/watch, which
 * need this page's own Origin and the per-server CSRF token in a custom header.
 *
 * The server, not the page, opens the sign-in page, so the authorization URL (it contains `state`)
 * never reaches a response or a log. EVE tokens never leave the Context / auth.ts.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { jumpClones, walletActivity } from "./activity.js";
import { walletIncome } from "./income.js";
import { marketLookup } from "./appraise.js";
import { LoginError, type LoginErrorCode, openBrowser } from "./auth.js";
import { type CostBasis, blueprintCost } from "./blueprintCost.js";
import { blueprints } from "./blueprints.js";
import { contracts } from "./buyback.js";
import { industryJobs, marketOrders, skillQueue, wallet } from "./character.js";
import { killmails } from "./killmails.js";
import { notifications } from "./notifications.js";
import { piCommitment } from "./commitment.js";
import { type CharacterRecord, type Profile, loadConfig, missingScopes, saveConfig } from "./config.js";
import { pilotIntel, systemThreat } from "./intel.js";
import { miningLedger } from "./mining.js";
import { piExpiring, piForecast, piStorage } from "./pi.js";
import { editWatch, radarScan, radarSettings, resolveWatched } from "./radar.js";
import { localTimeZone, toLocal } from "./time.js";
import type { Context } from "./tools.js";

export const DEFAULT_DASHBOARD_PORT = 8643;
export const SUMMARY_TTL_MS = 60_000;
/** Pricing every blueprint takes hundreds of requests on a cold cache, so its result is kept longer. */
export const BLUEPRINT_COST_TTL_MS = 15 * 60_000;
export const BLUEPRINT_COST_ROWS = 50;

export type BlueprintCostFn = (ctx: Context, basis: CostBasis) => Promise<unknown>;
const defaultBlueprintCost: BlueprintCostFn = (ctx, basis) => blueprintCost(ctx, { basis, limit: BLUEPRINT_COST_ROWS, withMaterials: false });

/** A radar scan asks zKillboard once per watched name and per system, so its result is shared for a while. */
export const RADAR_TTL_MS = 2 * 60_000;

export type RadarFn = (ctx: Context) => Promise<unknown>;
/** Read-only scan with the saved settings: no notification, no state file, no chat lines. */
const defaultRadar: RadarFn = async (ctx) => radarScan(ctx, { settings: radarSettings(await loadConfig()) });

/** One change to the radar's watch list: a name to add (checked against ESI) and / or one to remove. */
export interface WatchEdit {
  add?: string;
  remove?: string;
}
/** Applies the change and returns the new list; throws with a message for the user when it cannot. */
export type WatchFn = (ctx: Context, edit: WatchEdit) => Promise<string[]>;
const defaultWatch: WatchFn = async (ctx, edit) => {
  const add = edit.add ? [(await resolveWatched(ctx, edit.add)).name] : [];
  // Read after the lookup, so a change saved meanwhile is not overwritten.
  const cfg = await loadConfig();
  const watch = editWatch(cfg.radar?.watch ?? [], add, edit.remove ? [edit.remove] : []);
  await saveConfig({ ...cfg, radar: { ...cfg.radar, watch } });
  return watch;
};
export const WATCH_NAME_MAX = 100;

export type IntelKind = "entity" | "system";
export type IntelFn = (ctx: Context, kind: IntelKind, q: string) => Promise<unknown>;
const defaultIntel: IntelFn = (ctx, kind, q) => (kind === "system" ? systemThreat(ctx, q) : pilotIntel(ctx, q));

/** Limits of ?q= on /api/market: every line costs an order book request per hub. */
export const MARKET_MAX_LINES = 30;
export const MARKET_MAX_CHARS = 4000;

export type MarketLookupFn = (ctx: Context, text: string) => Promise<unknown>;

/** Package-root web/ folder, located from the compiled file (dist/dashboard.js -> ../web). */
export const DEFAULT_WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");

/** The dashboard shows what is still news: notifications of the last days, each character's last few losses. */
export const DASHBOARD_NOTIFICATION_DAYS = 3;
export const DASHBOARD_LOSS_DAYS = 14;
export const DASHBOARD_LOSS_ROWS = 5;

export type SectionName = "pi" | "pi_storage" | "pi_forecast" | "pi_commitment" | "skill_queue" | "industry" | "mining" | "blueprints" | "wallet" | "wallet_activity" | "wallet_income" | "orders" | "contracts" | "clones" | "notifications" | "losses";
export type Section = (ctx: Context) => Promise<unknown>;

export const SECTIONS: Record<SectionName, Section> = {
  pi: (ctx) => piExpiring(ctx, 24 * 365),
  pi_storage: (ctx) => piStorage(ctx),
  pi_forecast: (ctx) => piForecast(ctx),
  pi_commitment: async (ctx) => piCommitment(ctx, (await loadConfig()).commitment),
  skill_queue: (ctx) => skillQueue(ctx),
  industry: (ctx) => industryJobs(ctx),
  mining: (ctx) => miningLedger(ctx, { withValue: true }),
  blueprints: (ctx) => blueprints(ctx),
  wallet: (ctx) => wallet(ctx),
  wallet_activity: (ctx) => walletActivity(ctx),
  wallet_income: (ctx) => walletIncome(ctx),
  orders: (ctx) => marketOrders(ctx),
  contracts: (ctx) => contracts(ctx),
  clones: (ctx) => jumpClones(ctx),
  notifications: (ctx) => notifications(ctx, { days: DASHBOARD_NOTIFICATION_DAYS }),
  losses: (ctx) => killmails(ctx, { kind: "losses", days: DASHBOARD_LOSS_DAYS, limit: DASHBOARD_LOSS_ROWS }),
};

/** The pi profile has no access to the rest, so those sections are left out instead of failing. */
const PROFILE_SECTIONS: Record<Profile, readonly SectionName[]> = {
  pi: ["pi", "pi_storage", "pi_forecast", "pi_commitment"],
  full: Object.keys(SECTIONS) as SectionName[],
};

/** Logged-in characters and the scopes of the profile each one still lacks (no network). */
async function logins(ctx: Context, profile: Profile) {
  const characters = await ctx.characters();
  return { characters: characters.map((c) => ({ character: c.name, character_id: c.id, missing_scopes: missingScopes(c, profile) })) };
}

/** Builds the /api/summary body. A section that throws becomes `{ error }`; the others still return. */
export async function buildSummary(ctx: Context, sections: Record<SectionName, Section> = SECTIONS, profile: Profile = "full") {
  const names = PROFILE_SECTIONS[profile];
  const results = await Promise.all(
    names.map(async (name) => {
      try {
        return await sections[name](ctx);
      } catch (err) {
        return { error: (err as Error)?.message ?? String(err) };
      }
    }),
  );
  const loginList = await logins(ctx, profile).catch((err) => ({ error: (err as Error)?.message ?? String(err) }));
  const generatedAt = new Date().toISOString();
  return {
    generated_at: generatedAt,
    generated_at_local: toLocal(generatedAt),
    timezone: localTimeZone(),
    profile,
    logins: loginList,
    ...Object.fromEntries(names.map((n, i) => [n, results[i]])),
  };
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

/** Custom header carrying the CSRF token. A cross-origin page cannot send it without a CORS preflight, which is never granted. */
export const CSRF_HEADER = "x-eve-wingman-csrf";
const MAX_BODY = 1024;

/** Runs one SSO login; calls `open` with the authorization URL. */
export type LoginFn = (open: (url: string) => void) => Promise<CharacterRecord>;

/** Public login state. Holds names, ids and codes only: no URL, state, code, verifier, token or raw error text. */
export interface LoginStatus {
  state: "idle" | "pending" | "success" | "error";
  /** Identifies the attempt so a page only reports the one it was watching. */
  attempt?: string;
  /** Character whose button was pressed. EVE SSO may return another one. */
  requested?: { id: number; name: string };
  character?: { id: number; name: string };
  /** The login returned a character other than `requested`. */
  mismatch?: boolean;
  /** Scopes the new login still lacks. */
  missing_scopes?: string[];
  error?: LoginErrorCode | "failed";
}

export interface DashboardOptions {
  ctx: Context;
  /** 0 picks a free port. */
  port: number;
  webDir?: string;
  /** Only loopback is allowed; anything else is rejected. */
  host?: "127.0.0.1";
  /** Summary cache lifetime (default 60 s). */
  ttlMs?: number;
  /** Clock for the cache (tests). */
  now?: () => number;
  /** Section implementations (tests). */
  sections?: Record<SectionName, Section>;
  /** Blueprint cost implementation (tests). */
  blueprintCost?: BlueprintCostFn;
  /** Blueprint cost cache lifetime (default 15 min). */
  costTtlMs?: number;
  /** Radar scan implementation (tests). */
  radar?: RadarFn;
  /** Radar cache lifetime (default 2 min). */
  radarTtlMs?: number;
  /** Market lookup implementation (tests). */
  market?: MarketLookupFn;
  /** Watch list change implementation (tests); default: the config file. */
  radarWatch?: WatchFn;
  /** Intel lookup implementation (tests). */
  intel?: IntelFn;
  /** Scope profile, read for every summary and login result (default "full"). */
  profile?: () => Promise<Profile>;
  /** Login implementation. Without it POST /api/login answers 501. */
  login?: LoginFn;
  /** Opens the sign-in page (default: the system's default browser). */
  openUrl?: (url: string) => void;
}

/** Reads a small body; undefined when it is larger than MAX_BODY (the rest is drained, not kept). */
async function readBody(req: http.IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size <= MAX_BODY) chunks.push(c);
  }
  return size > MAX_BODY ? undefined : Buffer.concat(chunks).toString("utf8");
}

export interface Dashboard {
  server: http.Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

/**
 * Resolves a URL path to a file inside webDir, or null if it is malformed or escapes webDir.
 * Rejects "..", encoded traversal, backslashes, NUL and absolute/drive paths outright.
 */
export function resolveStatic(webDir: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/")) return null;
  if (decoded.includes("\\") || decoded.includes("\0") || decoded.includes(":")) return null;
  const segments = decoded.split("/").filter((s) => s !== "");
  if (segments.some((s) => s === "." || s === "..")) return null;
  const rel = segments.length ? segments.join("/") : "index.html";
  const root = path.resolve(webDir);
  const full = path.resolve(root, rel);
  const relCheck = path.relative(root, full);
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) return null;
  return full;
}

export async function startDashboard(opts: DashboardOptions): Promise<Dashboard> {
  const host = opts.host ?? "127.0.0.1";
  if (host !== "127.0.0.1") throw new Error("The dashboard only binds to 127.0.0.1.");
  const webDir = path.resolve(opts.webDir ?? DEFAULT_WEB_DIR);
  const ttl = opts.ttlMs ?? SUMMARY_TTL_MS;
  const now = opts.now ?? Date.now;
  const sections = opts.sections ?? SECTIONS;
  const profile = opts.profile ?? (async (): Promise<Profile> => "full");

  let cached: { at: number; body: string } | undefined;
  let inflight: Promise<string> | undefined;
  let generation = 0;
  /** Drops the cached summary and disowns one being computed, which may hold pre-login data. */
  const invalidateSummary = () => {
    generation++;
    cached = undefined;
    inflight = undefined;
    costs.clear();
  };

  const costTtl = opts.costTtlMs ?? BLUEPRINT_COST_TTL_MS;
  const costFn = opts.blueprintCost ?? defaultBlueprintCost;
  /** One entry per basis (`at` null while computing); a failed one is dropped so the next request retries. */
  const costs = new Map<CostBasis, { at: number | null; body: Promise<string> }>();
  const cost = (basis: CostBasis): Promise<string> => {
    const hit = costs.get(basis);
    if (hit && (hit.at === null || now() - hit.at < costTtl)) return hit.body;
    const entry: { at: number | null; body: Promise<string> } = {
      at: null,
      body: (async () => costFn(opts.ctx, basis))().then((r) => {
        const generatedAt = new Date().toISOString();
        entry.at = now();
        return JSON.stringify({ generated_at: generatedAt, generated_at_local: toLocal(generatedAt), ...(r as object) });
      }),
    };
    entry.body.catch(() => {
      if (costs.get(basis) === entry) costs.delete(basis);
    });
    costs.set(basis, entry);
    return entry.body;
  };
  const radarTtl = opts.radarTtlMs ?? RADAR_TTL_MS;
  /** `at` null while scanning; a failed scan is dropped so the next request retries. */
  let radarEntry: { at: number | null; body: Promise<string> } | undefined;
  const radar = (): Promise<string> => {
    if (radarEntry && (radarEntry.at === null || now() - radarEntry.at < radarTtl)) return radarEntry.body;
    const entry: { at: number | null; body: Promise<string> } = {
      at: null,
      body: (async () => (opts.radar ?? defaultRadar)(opts.ctx))().then((r) => {
        const generatedAt = new Date().toISOString();
        entry.at = now();
        return JSON.stringify({ generated_at: generatedAt, generated_at_local: toLocal(generatedAt), ...(r as object) });
      }),
    };
    entry.body.catch(() => {
      if (radarEntry === entry) radarEntry = undefined;
    });
    radarEntry = entry;
    return entry.body;
  };
  const summary = (): Promise<string> => {
    if (cached && now() - cached.at < ttl) return Promise.resolve(cached.body);
    if (!inflight) {
      const gen = generation;
      inflight = profile()
        .then((p) => buildSummary(opts.ctx, sections, p))
        .then((s) => {
          const body = JSON.stringify(s);
          if (gen === generation) cached = { at: now(), body };
          return body;
        })
        .finally(() => {
          if (gen === generation) inflight = undefined;
        });
    }
    return inflight;
  };

  const csrfToken = randomBytes(32).toString("base64url");
  const csrfOk = (given: unknown): boolean => {
    if (typeof given !== "string") return false;
    const a = Buffer.from(given);
    const b = Buffer.from(csrfToken);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const openUrl = (url: string) => {
    try {
      (opts.openUrl ?? openBrowser)(url);
    } catch {
      console.error("dashboard: could not open the browser");
    }
  };
  let loginStatus: LoginStatus = { state: "idle" };
  /** Sign-in page of the login in progress. In memory only: it contains `state`. */
  let pendingUrl: string | undefined;

  const startLogin = (run: LoginFn, requested: LoginStatus["requested"]) => {
    const base: LoginStatus = { state: "pending", attempt: randomBytes(8).toString("hex"), ...(requested ? { requested } : {}) };
    loginStatus = base;
    const open = (url: string) => {
      pendingUrl = url;
      openUrl(url);
    };
    // There is one callback port, so loginStatus.state === "pending" is the lock.
    void (async () => run(open))()
      .then(
        async (c): Promise<LoginStatus> => ({
          ...base,
          state: "success",
          character: { id: c.id, name: c.name },
          mismatch: requested !== undefined && requested.id !== c.id,
          missing_scopes: missingScopes(c, await profile().catch((): Profile => "full")),
        }),
        (err): LoginStatus => {
          // Raw messages can quote SSO responses; only the code is logged or sent.
          const error = err instanceof LoginError ? err.code : "failed";
          console.error(`dashboard: login failed (${error})`);
          return { ...base, state: "error", error };
        },
      )
      .then((done) => {
        pendingUrl = undefined;
        // Before the status flips, so a page that sees "success" always fetches fresh data.
        invalidateSummary();
        loginStatus = done;
      });
  };

  let port = opts.port;
  const send = (res: http.ServerResponse, head: boolean, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) => {
    res.writeHead(status, {
      "Content-Type": type,
      "Content-Length": String(Buffer.byteLength(body)),
      "X-Content-Type-Options": "nosniff",
      // No framing: the login button must not be clickjackable.
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'",
      ...extra,
    });
    res.end(head ? undefined : body);
  };
  const sendJson = (res: http.ServerResponse, head: boolean, status: number, body: string, extra: Record<string, string> = {}) =>
    send(res, head, status, "application/json; charset=utf-8", body, { "Cache-Control": "no-store", ...extra });
  const sendError = (res: http.ServerResponse, head: boolean, status: number, message: string, extra: Record<string, string> = {}) =>
    sendJson(res, head, status, JSON.stringify({ error: message }), extra);

  /** Checks every POST must pass; answers and returns false when one fails. */
  const postAllowed = (req: http.IncomingMessage, res: http.ServerResponse): boolean => {
    // The Host header was already checked, so this is the dashboard's own origin.
    if (req.headers.origin !== `http://${req.headers.host}`) sendError(res, false, 403, "Forbidden origin");
    else if (!csrfOk(req.headers[CSRF_HEADER])) sendError(res, false, 403, "Missing or invalid CSRF token");
    else if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) sendError(res, false, 415, "Expected application/json");
    else return true;
    return false;
  };
  /** The JSON object in the body; answers and returns undefined when there is none. */
  const jsonBody = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<Record<string, unknown> | undefined> => {
    const raw = await readBody(req);
    if (raw === undefined) return void sendError(res, false, 413, "Body too large");
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return void sendError(res, false, 400, "Bad request");
    }
  };

  /** Watch list changes run one after another: each reads and rewrites the config file. */
  let watchQueue: Promise<unknown> = Promise.resolve();
  const handleWatch = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (!postAllowed(req, res)) return;
    if ((await profile()) !== "full") return sendError(res, false, 404, "Not available in the pi profile");
    const body = await jsonBody(req, res);
    if (!body) return;
    const name = (v: unknown) => (typeof v === "string" && v.trim() && v.length <= WATCH_NAME_MAX ? v.trim() : undefined);
    const edit: WatchEdit = { add: name(body.add), remove: name(body.remove) };
    if ((body.add !== undefined && !edit.add) || (body.remove !== undefined && !edit.remove) || (!edit.add && !edit.remove)) {
      return sendError(res, false, 400, "Give a name to add or remove");
    }
    const run = watchQueue.then(() => (opts.radarWatch ?? defaultWatch)(opts.ctx, edit));
    watchQueue = run.catch(() => {});
    try {
      const watch = await run;
      radarEntry = undefined; // the next scan uses the new list
      return sendJson(res, false, 200, JSON.stringify({ watch }));
    } catch (err) {
      // Sent as it is: it says which name was not found or that the list is full.
      const message = (err as Error)?.message ?? String(err);
      console.error(`dashboard: watch list change failed: ${message}`);
      return sendError(res, false, 400, message);
    }
  };

  const handleLogin = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (!postAllowed(req, res)) return;
    if (!opts.login) return sendError(res, false, 501, "Login is not available");

    const body = await jsonBody(req, res);
    if (!body) return;
    const characterId = body.character_id;
    let requested: LoginStatus["requested"];
    if (characterId !== undefined) {
      const c = (await opts.ctx.characters()).find((x) => x.id === characterId);
      if (!c) return sendError(res, false, 400, "Unknown character");
      requested = { id: c.id, name: c.name };
    }

    // No await between this check and startLogin(): two requests cannot both start one.
    const joined = loginStatus.state === "pending";
    if (!joined) startLogin(opts.login, requested);
    else if (pendingUrl !== undefined) openUrl(pendingUrl);
    return sendJson(res, false, 202, JSON.stringify({ ...loginStatus, joined }));
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = req.method ?? "";
    const head = method === "HEAD";
    const hostHeader = req.headers.host;
    if (hostHeader !== `127.0.0.1:${port}` && hostHeader !== `localhost:${port}`) return sendError(res, head, 403, "Forbidden host");
    const rawUrl = req.url ?? "/";
    const urlPath = rawUrl.split("?")[0].split("#")[0];
    if (urlPath === "/api/login") {
      if (method !== "POST") return sendError(res, head, 405, "Method not allowed", { Allow: "POST" });
      return handleLogin(req, res);
    }
    if (urlPath === "/api/radar/watch") {
      if (method !== "POST") return sendError(res, head, 405, "Method not allowed", { Allow: "POST" });
      return handleWatch(req, res);
    }
    if (method !== "GET" && !head) return sendError(res, false, 405, "Method not allowed", { Allow: "GET, HEAD" });
    if (!rawUrl.startsWith("/")) return sendError(res, head, 400, "Bad request");

    if (urlPath === "/api/health") return sendJson(res, head, 200, JSON.stringify({ ok: true }));
    if (urlPath === "/api/login/status") return sendJson(res, head, 200, JSON.stringify({ ...loginStatus, csrf_token: csrfToken }));
    if (urlPath === "/api/summary") {
      try {
        return sendJson(res, head, 200, await summary());
      } catch (err) {
        console.error(`dashboard: summary failed: ${(err as Error)?.message ?? err}`);
        return sendError(res, head, 500, "Summary failed");
      }
    }
    const query = new URLSearchParams(rawUrl.split("#")[0].split("?").slice(1).join("?"));
    if (urlPath === "/api/market") {
      const q = query.get("q") ?? "";
      const lines = q.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
      if (!lines.length) return sendError(res, head, 400, "q is empty");
      if (q.length > MARKET_MAX_CHARS || lines.length > MARKET_MAX_LINES) return sendError(res, head, 400, `At most ${MARKET_MAX_LINES} lines`);
      if ((await profile()) !== "full") return sendError(res, head, 404, "Not available in the pi profile");
      try {
        const result = await (opts.market ?? marketLookup)(opts.ctx, lines.join("\n"));
        const generatedAt = new Date().toISOString();
        return sendJson(res, head, 200, JSON.stringify({ generated_at: generatedAt, generated_at_local: toLocal(generatedAt), ...(result as object) }));
      } catch (err) {
        console.error(`dashboard: market lookup failed: ${(err as Error)?.message ?? err}`);
        return sendError(res, head, 500, "Market lookup failed");
      }
    }
    if (urlPath === "/api/radar") {
      if ((await profile()) !== "full") return sendError(res, head, 404, "Not available in the pi profile");
      try {
        return sendJson(res, head, 200, await radar());
      } catch (err) {
        // Sent as it is, like a summary section's error: it says what to turn on when the chat logs are missing.
        const message = (err as Error)?.message ?? String(err);
        console.error(`dashboard: radar failed: ${message}`);
        return sendError(res, head, 500, message);
      }
    }
    if (urlPath === "/api/intel") {
      const kind = query.get("kind") ?? "entity";
      const q = (query.get("q") ?? "").trim();
      if (kind !== "entity" && kind !== "system") return sendError(res, head, 400, "kind must be entity or system");
      if (!q || q.length > WATCH_NAME_MAX) return sendError(res, head, 400, "q is empty or too long");
      if ((await profile()) !== "full") return sendError(res, head, 404, "Not available in the pi profile");
      try {
        const result = await (opts.intel ?? defaultIntel)(opts.ctx, kind, q);
        const generatedAt = new Date().toISOString();
        return sendJson(res, head, 200, JSON.stringify({ generated_at: generatedAt, generated_at_local: toLocal(generatedAt), lookup: kind, ...(result as object) }));
      } catch (err) {
        // Sent as it is: it says that no such name exists.
        const message = (err as Error)?.message ?? String(err);
        console.error(`dashboard: intel lookup failed: ${message}`);
        return sendError(res, head, 500, message);
      }
    }
    if (urlPath === "/api/blueprint-cost") {
      const basis = query.get("basis") ?? "sell";
      if (basis !== "sell" && basis !== "buy") return sendError(res, head, 400, "basis must be sell or buy");
      if ((await profile()) !== "full") return sendError(res, head, 404, "Not available in the pi profile");
      try {
        return sendJson(res, head, 200, await cost(basis));
      } catch (err) {
        console.error(`dashboard: blueprint cost failed: ${(err as Error)?.message ?? err}`);
        return sendError(res, head, 500, "Blueprint cost failed");
      }
    }
    if (urlPath === "/api" || urlPath.startsWith("/api/")) return sendError(res, head, 404, "Not found");

    const file = resolveStatic(webDir, urlPath);
    if (!file) return sendError(res, head, 404, "Not found");
    let data: Buffer;
    try {
      const st = await fs.stat(file);
      if (!st.isFile()) return sendError(res, head, 404, "Not found");
      data = await fs.readFile(file);
    } catch {
      return sendError(res, head, 404, "Not found");
    }
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    return send(res, head, 200, type, data, { "Cache-Control": "no-cache" });
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(`dashboard: ${(err as Error)?.message ?? err}`);
      if (!res.headersSent) sendError(res, false, 500, "Internal error");
      else res.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;

  return {
    server,
    port,
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        (server as any).closeAllConnections?.();
      }),
  };
}
