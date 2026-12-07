import { userAgent } from "./config.js";

/**
 * EVE Ref reference data (https://docs.everef.net/datasets/reference-data.html): static game
 * data that ESI does not serve, here the materials and products of a blueprint.
 *
 *   GET https://ref-data.everef.net/blueprints/{blueprint_type_id}
 *
 * Only type ids are sent. Blueprint data is static, so answers (including "no such
 * blueprint") are cached for the life of the process; a few requests run at a time.
 */

export const REF_BASE = "https://ref-data.everef.net";

export interface RefActivity {
  time?: number;
  materials?: Record<string, { type_id: number; quantity: number }>;
  products?: Record<string, { type_id: number; quantity: number; probability?: number }>;
}

export interface RefBlueprint {
  blueprint_type_id: number;
  max_production_limit?: number;
  activities?: Partial<Record<string, RefActivity>>;
}

export class RefError extends Error {
  constructor(
    public status: number,
    public path: string,
    message: string,
  ) {
    super(`EVE Ref ${status} on ${path}: ${message}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RefClient {
  private cache = new Map<number, Promise<RefBlueprint | null>>();
  private active = 0;
  private queue: Array<() => void> = [];
  network = 0;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly maxConcurrency = 4,
    private readonly retryDelayMs = 1500,
  ) {}

  /** Blueprint data, or null when EVE Ref has no blueprint with that type id. */
  blueprint(typeId: number): Promise<RefBlueprint | null> {
    let p = this.cache.get(typeId);
    if (!p) {
      p = this.withSlot(() => this.fetchOne(typeId));
      this.cache.set(typeId, p);
      // A failure is not cached: the next call tries again.
      p.catch(() => this.cache.delete(typeId));
    }
    return p;
  }

  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  private async fetchOne(typeId: number): Promise<RefBlueprint | null> {
    const path = `/blueprints/${typeId}`;
    for (let attempt = 0; ; attempt++) {
      this.network++;
      const res = await this.fetchImpl(REF_BASE + path, {
        headers: { Accept: "application/json", "User-Agent": userAgent() },
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (res.status === 404) return null;
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleep(this.retryDelayMs * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new RefError(res.status, path, text.slice(0, 200) || res.statusText);
      try {
        return JSON.parse(text) as RefBlueprint;
      } catch {
        throw new RefError(res.status, path, "response was not JSON");
      }
    }
  }
}
