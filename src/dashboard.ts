/**
 * Local read-only dashboard: `eve-wingman dashboard`.
 *
 *   GET /api/summary  PI extractors and storage, skill queues, industry jobs, wallets, wallet activity and jump clones in one JSON
 *   GET /api/health   { ok: true }
 *   GET /*            static files from web/ (`/` -> web/index.html)
 *
 * Binds to 127.0.0.1 only, rejects foreign Host headers (DNS rebinding), serves GET/HEAD only,
 * sends no CORS headers. Tokens never leave the Context: responses carry tool output only.
 */
import http from "node:http";
import path from "node:path";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { jumpClones, walletActivity } from "./activity.js";
import { industryJobs, skillQueue, wallet } from "./character.js";
import { piExpiring, piStorage } from "./pi.js";
import { localTimeZone, toLocal } from "./time.js";
import type { Context } from "./tools.js";

export const DEFAULT_DASHBOARD_PORT = 8643;
export const SUMMARY_TTL_MS = 60_000;

/** Package-root web/ folder, located from the compiled file (dist/dashboard.js -> ../web). */
export const DEFAULT_WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");

export type SectionName = "pi" | "pi_storage" | "skill_queue" | "industry" | "wallet" | "wallet_activity" | "clones";
export type Section = (ctx: Context) => Promise<unknown>;

export const SECTIONS: Record<SectionName, Section> = {
  pi: (ctx) => piExpiring(ctx, 24 * 365),
  pi_storage: (ctx) => piStorage(ctx),
  skill_queue: (ctx) => skillQueue(ctx),
  industry: (ctx) => industryJobs(ctx),
  wallet: (ctx) => wallet(ctx),
  wallet_activity: (ctx) => walletActivity(ctx),
  clones: (ctx) => jumpClones(ctx),
};

/** Builds the /api/summary body. A section that throws becomes `{ error }`; the others still return. */
export async function buildSummary(ctx: Context, sections: Record<SectionName, Section> = SECTIONS) {
  const names = Object.keys(sections) as SectionName[];
  const results = await Promise.all(
    names.map(async (name) => {
      try {
        return await sections[name](ctx);
      } catch (err) {
        return { error: (err as Error)?.message ?? String(err) };
      }
    }),
  );
  const generatedAt = new Date().toISOString();
  return {
    generated_at: generatedAt,
    generated_at_local: toLocal(generatedAt),
    timezone: localTimeZone(),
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

  let cached: { at: number; body: string } | undefined;
  let inflight: Promise<string> | undefined;
  const summary = (): Promise<string> => {
    if (cached && now() - cached.at < ttl) return Promise.resolve(cached.body);
    if (!inflight) {
      inflight = buildSummary(opts.ctx, sections)
        .then((s) => {
          const body = JSON.stringify(s);
          cached = { at: now(), body };
          return body;
        })
        .finally(() => {
          inflight = undefined;
        });
    }
    return inflight;
  };

  let port = opts.port;
  const send = (res: http.ServerResponse, head: boolean, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) => {
    res.writeHead(status, {
      "Content-Type": type,
      "Content-Length": String(Buffer.byteLength(body)),
      "X-Content-Type-Options": "nosniff",
      ...extra,
    });
    res.end(head ? undefined : body);
  };
  const sendJson = (res: http.ServerResponse, head: boolean, status: number, body: string, extra: Record<string, string> = {}) =>
    send(res, head, status, "application/json; charset=utf-8", body, { "Cache-Control": "no-store", ...extra });
  const sendError = (res: http.ServerResponse, head: boolean, status: number, message: string, extra: Record<string, string> = {}) =>
    sendJson(res, head, status, JSON.stringify({ error: message }), extra);

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = req.method ?? "";
    const head = method === "HEAD";
    const hostHeader = req.headers.host;
    if (hostHeader !== `127.0.0.1:${port}` && hostHeader !== `localhost:${port}`) return sendError(res, head, 403, "Forbidden host");
    if (method !== "GET" && !head) return sendError(res, false, 405, "Method not allowed", { Allow: "GET, HEAD" });

    const rawUrl = req.url ?? "/";
    if (!rawUrl.startsWith("/")) return sendError(res, head, 400, "Bad request");
    const urlPath = rawUrl.split("?")[0].split("#")[0];

    if (urlPath === "/api/health") return sendJson(res, head, 200, JSON.stringify({ ok: true }));
    if (urlPath === "/api/summary") {
      try {
        return sendJson(res, head, 200, await summary());
      } catch (err) {
        console.error(`dashboard: summary failed: ${(err as Error)?.message ?? err}`);
        return sendError(res, head, 500, "Summary failed");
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
