import { userAgent } from "./config.js";

/**
 * Minimal ESI client written against the OpenAPI 3.1 spec at
 * https://esi.evetech.net/meta/openapi.json (compatibility date 2020-01-01).
 *
 * - Base URL has no version prefix; `X-Compatibility-Date` header is required.
 * - Respects `Expires` / `Cache-Control: max-age` and uses `ETag` +
 *   `If-None-Match` for conditional revalidation (304 costs fewer rate tokens).
 * - Honours the legacy error limit (X-ESI-Error-Limit-Remain/Reset, 420) and the
 *   floating-window rate limit (X-Ratelimit-*, 429 + Retry-After).
 * - Deduplicates concurrent identical requests and caps parallelism.
 */

export const ESI_BASE = "https://esi.evetech.net";
export const COMPATIBILITY_DATE = "2020-01-01";

export class EsiError extends Error {
  constructor(
    public status: number,
    public path: string,
    message: string,
  ) {
    super(`ESI ${status} on ${path}: ${message}`);
  }
}

interface CacheEntry {
  etag?: string;
  expiresAt: number; // epoch ms; 0 = must revalidate
  lastModified?: string;
  pages: number;
  data: unknown;
}

export interface EsiResponse<T> {
  data: T;
  pages: number;
  lastModified?: string;
  fromCache: boolean;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Bearer token provider; called lazily so tokens are only refreshed when needed. */
  token?: () => Promise<string>;
  /** Distinguishes cache entries for authenticated data (e.g. character id). */
  authKey?: string | number;
}

export interface EsiStats {
  network: number;
  cacheHits: number;
  notModified: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class EsiClient {
  private cache = new Map<string, CacheEntry>();
  private inflight = new Map<string, Promise<EsiResponse<unknown>>>();
  private errorRemain = 100;
  private errorResetAt = 0;
  private blockedUntil = 0;
  private active = 0;
  private queue: Array<() => void> = [];
  readonly stats: EsiStats = { network: 0, cacheHits: 0, notModified: 0 };

  constructor(
    private readonly maxConcurrency = 8,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request<T>(path: string, opts: RequestOptions = {}): Promise<EsiResponse<T>> {
    const method = opts.method ?? "GET";
    const url = new URL(path, ESI_BASE);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const bodyText = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const key = `${method} ${url.toString()} ${bodyText ?? ""} ${opts.authKey ?? ""}`;

    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      this.stats.cacheHits++;
      return { data: cached.data as T, pages: cached.pages, lastModified: cached.lastModified, fromCache: true };
    }

    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<EsiResponse<T>>;

    const p = this.withSlot(() => this.doFetch<T>(key, method, url, bodyText, opts, cached)).finally(() =>
      this.inflight.delete(key),
    );
    this.inflight.set(key, p as Promise<EsiResponse<unknown>>);
    return p;
  }

  /** Fetches every page of a paginated GET route (X-Pages) and concatenates results. */
  async getAllPages<T>(path: string, opts: RequestOptions = {}): Promise<T[]> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const first = await this.request<T[]>(path, { ...opts, query: { ...opts.query, page: 1 } });
      if (first.pages <= 1) return first.data;
      const rest = await Promise.all(
        Array.from({ length: first.pages - 1 }, (_, i) =>
          this.request<T[]>(path, { ...opts, query: { ...opts.query, page: i + 2 } }),
        ),
      );
      // ESI docs: all pages of one snapshot share Last-Modified. If not, data was
      // refreshed mid-fetch; retry once.
      const consistent = rest.every((r) => r.lastModified === first.lastModified);
      if (consistent || attempt === 1) return first.data.concat(...rest.map((r) => r.data));
    }
    throw new Error("unreachable");
  }

  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  private async waitForLimits(): Promise<void> {
    const now = Date.now();
    if (this.blockedUntil > now) await sleep(this.blockedUntil - now);
    // Keep a safety margin on the legacy error budget.
    if (this.errorRemain <= 10 && this.errorResetAt > Date.now()) {
      await sleep(this.errorResetAt - Date.now() + 250);
    }
  }

  private updateLimits(res: Response): void {
    const remain = res.headers.get("x-esi-error-limit-remain");
    const reset = res.headers.get("x-esi-error-limit-reset");
    if (remain !== null) this.errorRemain = Number(remain);
    if (reset !== null) this.errorResetAt = Date.now() + Number(reset) * 1000;

    const rlRemain = res.headers.get("x-ratelimit-remaining");
    const rlLimit = res.headers.get("x-ratelimit-limit"); // e.g. "150/15m"
    if (rlRemain !== null && rlLimit) {
      const max = Number(rlLimit.split("/")[0]);
      if (Number.isFinite(max) && Number(rlRemain) < max * 0.05) {
        // Close to the floating-window limit: slow down instead of hitting 429.
        this.blockedUntil = Math.max(this.blockedUntil, Date.now() + 2000);
      }
    }
  }

  private async doFetch<T>(
    key: string,
    method: string,
    url: URL,
    bodyText: string | undefined,
    opts: RequestOptions,
    cached: CacheEntry | undefined,
  ): Promise<EsiResponse<T>> {
    for (let attempt = 0; ; attempt++) {
      await this.waitForLimits();
      const headers: Record<string, string> = {
        Accept: "application/json",
        "X-Compatibility-Date": COMPATIBILITY_DATE,
        "User-Agent": userAgent(),
      };
      if (bodyText !== undefined) headers["Content-Type"] = "application/json";
      if (cached?.etag) headers["If-None-Match"] = cached.etag;
      if (opts.token) headers["Authorization"] = `Bearer ${await opts.token()}`;

      this.stats.network++;
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, body: bodyText, signal: AbortSignal.timeout(30_000) });
      } catch (err) {
        if (attempt < 1) {
          await sleep(1000);
          continue;
        }
        throw err;
      }
      this.updateLimits(res);

      if (res.status === 304 && cached) {
        this.stats.notModified++;
        cached.expiresAt = expiryFrom(res);
        return { data: cached.data as T, pages: cached.pages, lastModified: cached.lastModified, fromCache: true };
      }

      if (res.ok) {
        const data = (await res.json()) as T;
        const entry: CacheEntry = {
          etag: res.headers.get("etag") ?? undefined,
          expiresAt: expiryFrom(res),
          lastModified: res.headers.get("last-modified") ?? undefined,
          pages: Number(res.headers.get("x-pages") ?? 1) || 1,
          data,
        };
        if (entry.expiresAt > Date.now() || entry.etag) this.cache.set(key, entry);
        return { data, pages: entry.pages, lastModified: entry.lastModified, fromCache: false };
      }

      const retryAfter = Number(res.headers.get("retry-after") ?? NaN);
      const text = await res.text().catch(() => "");
      let message = text;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        /* not JSON */
      }

      if (res.status === 420 || res.status === 429) {
        const waitMs = Number.isFinite(retryAfter)
          ? retryAfter * 1000
          : Math.max(this.errorResetAt - Date.now(), 1000);
        this.blockedUntil = Date.now() + waitMs;
        if (attempt < 1 && waitMs <= 60_000) continue;
        throw new EsiError(res.status, url.pathname, `rate limited, retry after ${Math.ceil(waitMs / 1000)}s`);
      }
      // 5xx costs no rate-limit tokens; back off and retry (e.g. 520 MktMarketOpening
      // while a region's market is being loaded server-side).
      if (res.status >= 500 && attempt < 3) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (/MktMarketOpening/.test(message)) {
        message = "the market for this region is still loading on the EVE server; try again in a minute";
      }
      throw new EsiError(res.status, url.pathname, message || res.statusText);
    }
  }
}

function expiryFrom(res: Response): number {
  const cc = res.headers.get("cache-control") ?? "";
  const maxAge = /max-age=(\d+)/.exec(cc);
  if (maxAge) return Date.now() + Number(maxAge[1]) * 1000;
  const expires = res.headers.get("expires");
  if (expires) {
    // Compare against server Date to avoid local clock skew.
    const serverNow = Date.parse(res.headers.get("date") ?? "") || Date.now();
    const delta = Date.parse(expires) - serverNow;
    if (Number.isFinite(delta)) return Date.now() + Math.max(delta, 0);
  }
  return 0;
}
