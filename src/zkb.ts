import { userAgent } from "./config.js";

/**
 * Minimal zKillboard API client (https://github.com/zKillboard/zKillboard/wiki/API-(Killmails)).
 *
 * - Sends the app User-Agent (zKillboard rejects requests without one) and lets fetch
 *   negotiate gzip.
 * - One request at a time, at least `minGapMs` apart, so a burst of tool calls stays
 *   well under zKillboard's rate limit.
 * - Responses are cached in memory for `ttlMs`; identical concurrent requests are merged.
 */

export const ZKB_BASE = "https://zkillboard.com/api";

export class ZkbError extends Error {
  constructor(
    public status: number,
    public path: string,
    message: string,
  ) {
    super(`zKillboard ${status} on ${path}: ${message}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ZkbClient {
  private cache = new Map<string, { at: number; data: unknown }>();
  private inflight = new Map<string, Promise<unknown>>();
  private chain: Promise<unknown> = Promise.resolve();
  private lastAt = 0;
  network = 0;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly ttlMs = 5 * 60_000,
    private readonly minGapMs = 500,
  ) {}

  /** GET `${ZKB_BASE}${path}`; `path` starts with "/" and ends with "/" (zKillboard wants the trailing slash). */
  get<T>(path: string): Promise<T> {
    const hit = this.cache.get(path);
    if (hit && Date.now() - hit.at < this.ttlMs) return Promise.resolve(hit.data as T);
    const existing = this.inflight.get(path);
    if (existing) return existing as Promise<T>;

    const p = (this.chain = this.chain.catch(() => undefined).then(() => this.fetchOne<T>(path))).finally(() =>
      this.inflight.delete(path),
    );
    this.inflight.set(path, p);
    return p as Promise<T>;
  }

  private async fetchOne<T>(path: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const wait = this.lastAt + this.minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastAt = Date.now();
      this.network++;
      const res = await this.fetchImpl(ZKB_BASE + path, {
        headers: { Accept: "application/json", "User-Agent": userAgent() },
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new ZkbError(res.status, path, text.slice(0, 200) || res.statusText);
      let data: T;
      try {
        data = JSON.parse(text) as T;
      } catch {
        throw new ZkbError(res.status, path, "response was not JSON (zKillboard may be down or blocking the request)");
      }
      this.cache.set(path, { at: Date.now(), data });
      return data;
    }
  }
}
