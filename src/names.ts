import { promises as fs } from "node:fs";
import path from "node:path";
import { configDir } from "./config.js";
import { type EsiClient, EsiError } from "./esi.js";

/** Lets the resolver read player-structure names with a character's token. */
export interface StructureAccess {
  /** Character id; negative results are cached per character. */
  key: number;
  token: () => Promise<string>;
}

// Static id ranges (https://developers.eveonline.com/docs/guides/id-ranges/).
const isStation = (id: number) => id >= 60_000_000 && id < 64_000_000;
const isSolarSystem = (id: number) => id >= 30_000_000 && id < 33_000_000;
/** Player structures (Upwell) have item ids well above the static ranges. */
const isStructureCandidate = (id: number) => id >= 1_000_000_000_000;

/**
 * id <-> name resolution with caching. Type / system / schematic names are
 * static game data, so they are cached in memory for the life of the process
 * and persisted to a small JSON file (non-secret) between runs.
 *
 *   POST /universe/ids    (names -> ids, max 500 per call, exact, case-insensitive)
 *   POST /universe/names  (ids -> names, max 1000 per call)
 */

interface NameCacheFile {
  version: 1;
  idToName: Record<string, string>;
  typeByName: Record<string, { id: number; name: string } | null>;
}

const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export class NameResolver {
  private idToName = new Map<number, string>();
  private typeByName = new Map<string, { id: number; name: string } | null>();
  private planetCache = new Map<number, { name: string; systemId: number }>();
  private typeInfoCache = new Map<number, { volume: number; packagedVolume: number; capacity: number }>();
  private schematicCache = new Map<number, { name: string; cycleTime: number }>();
  /** Player structure names (in memory only: they can be renamed). */
  private structureCache = new Map<number, string>();
  /** "<characterId>:<structureId>" pairs that returned 401/403/404. */
  private structureDenied = new Set<string>();
  private loaded?: Promise<void>;
  private saveTimer?: NodeJS.Timeout;

  constructor(
    private readonly esi: EsiClient,
    private readonly persistPath: string | null = path.join(configDir(), "name-cache.json"),
  ) {}

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      if (!this.persistPath) return;
      try {
        const f = JSON.parse(await fs.readFile(this.persistPath, "utf8")) as NameCacheFile;
        if (f.version !== 1) return;
        for (const [k, v] of Object.entries(f.idToName)) this.idToName.set(Number(k), v);
        for (const [k, v] of Object.entries(f.typeByName)) if (v) this.typeByName.set(k, v);
      } catch {
        /* no cache yet */
      }
    })();
    return this.loaded;
  }

  private scheduleSave(): void {
    if (!this.persistPath || this.saveTimer) return;
    this.saveTimer = setTimeout(() => void this.flush(), 2000);
    this.saveTimer.unref();
  }

  /** Writes the name cache to disk now. */
  async flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.persistPath) return;
    const file: NameCacheFile = {
      version: 1,
      idToName: Object.fromEntries(this.idToName),
      // Only persist positive hits; misses may become valid after a game patch.
      typeByName: Object.fromEntries([...this.typeByName].filter(([, v]) => v)),
    };
    try {
      await fs.mkdir(path.dirname(this.persistPath), { recursive: true });
      await fs.writeFile(this.persistPath, JSON.stringify(file), "utf8");
    } catch (err) {
      console.error("eve-wingman: could not persist name cache:", err);
    }
  }

  /** Resolves item names to type ids. Unknown names map to null. */
  async typeIds(names: string[]): Promise<Map<string, { id: number; name: string } | null>> {
    await this.load();
    const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
    const missing = wanted.filter((n) => !this.typeByName.has(n.toLowerCase()));
    for (const batch of chunk(missing, 500)) {
      const { data } = await this.esi.request<Partial<Record<string, { id: number; name: string }[]>>>("/universe/ids", {
        method: "POST",
        body: batch,
      });
      const hits = new Map((data.inventory_types ?? []).map((t) => [t.name.toLowerCase(), t]));
      for (const n of batch) {
        const hit = hits.get(n.toLowerCase()) ?? null;
        this.typeByName.set(n.toLowerCase(), hit);
        if (hit) this.idToName.set(hit.id, hit.name);
      }
      this.scheduleSave();
    }
    return new Map(wanted.map((n) => [n, this.typeByName.get(n.toLowerCase()) ?? null]));
  }

  /** Resolves an exact corporation name (case-insensitive), or null when unknown. */
  async corporation(name: string): Promise<{ id: number; name: string } | null> {
    const { data } = await this.esi.request<{ corporations?: { id: number; name: string }[] }>("/universe/ids", {
      method: "POST",
      body: [name.trim()],
    });
    return data.corporations?.find((c) => c.name.toLowerCase() === name.trim().toLowerCase()) ?? null;
  }

  /** Resolves ids (types, solar systems, stations, characters...) to names. */
  async names(ids: number[]): Promise<Map<number, string>> {
    await this.load();
    const unique = [...new Set(ids)];
    const missing = unique.filter((id) => !this.idToName.has(id));
    for (const batch of chunk(missing, 1000)) {
      const { data } = await this.esi.request<{ id: number; name: string; category: string }[]>("/universe/names", {
        method: "POST",
        body: batch,
      });
      for (const r of data) this.idToName.set(r.id, r.name);
      this.scheduleSave();
    }
    return new Map(unique.map((id) => [id, this.idToName.get(id) ?? `#${id}`]));
  }

  /**
   * Player structure name via GET /universe/structures/{id} (esi-universe.read_structures.v1,
   * character must be on the structure's ACL). `access` lists the characters to try, in
   * order (the requesting character first, then the other logged-in characters with the
   * scope); the first one that is allowed wins and the name is cached for everyone.
   * Forbidden / not found is cached per character+structure pair so repeated lookups don't
   * burn the ESI error limit. If nobody can read it, returns "Structure #<id>". With an
   * empty `access` no request is made.
   */
  async structure(structureId: number, access: readonly StructureAccess[] = []): Promise<string> {
    const hit = this.structureCache.get(structureId);
    if (hit) return hit;
    const tried = new Set<number>();
    for (const a of access) {
      if (tried.has(a.key)) continue;
      tried.add(a.key);
      const negKey = `${a.key}:${structureId}`;
      if (this.structureDenied.has(negKey)) continue;
      try {
        const { data } = await this.esi.request<{ name: string; solar_system_id: number }>(`/universe/structures/${structureId}`, {
          token: a.token,
          authKey: a.key,
        });
        this.structureCache.set(structureId, data.name);
        return data.name;
      } catch (err) {
        if (err instanceof EsiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
          this.structureDenied.add(negKey);
        } else {
          console.error(`eve-wingman: structure ${structureId} lookup failed:`, (err as Error).message);
        }
      }
    }
    return `Structure #${structureId}`;
  }

  /**
   * Names for location ids as found in orders, assets and industry jobs:
   * NPC stations / outposts and solar systems via POST /universe/names, player
   * structures via `structure()` (tries the characters in `access` in order), anything
   * else "Location #<id>".
   */
  async locations(ids: number[], access: readonly StructureAccess[] = []): Promise<Map<number, string>> {
    const unique = [...new Set(ids)];
    const out = new Map<number, string>();
    const staticIds = unique.filter((id) => isStation(id) || isSolarSystem(id));
    if (staticIds.length) {
      let resolved: Map<number, string>;
      try {
        resolved = await this.names(staticIds);
      } catch {
        // POST /universe/names rejects the whole batch if one id is unknown; fall back per id.
        resolved = new Map();
        for (const id of staticIds) {
          const one = await this.names([id]).catch(() => null);
          if (one) resolved.set(id, one.get(id)!);
        }
      }
      for (const id of staticIds) out.set(id, resolved.get(id) ?? `Location #${id}`);
    }
    await Promise.all(
      unique
        .filter((id) => !out.has(id))
        .map(async (id) => {
          if (isStructureCandidate(id)) out.set(id, await this.structure(id, access));
          else out.set(id, `Location #${id}`);
        }),
    );
    return out;
  }

  async planet(planetId: number): Promise<{ name: string; systemId: number }> {
    const hit = this.planetCache.get(planetId);
    if (hit) return hit;
    const { data } = await this.esi.request<{ name: string; system_id: number }>(`/universe/planets/${planetId}`);
    const v = { name: data.name, systemId: data.system_id };
    this.planetCache.set(planetId, v);
    return v;
  }

  /** Unit volume, packaged volume (smaller for ships) and (for containers / PI structures) capacity of a type, in m3; 0 when ESI gives none. */
  async typeInfo(typeId: number): Promise<{ volume: number; packagedVolume: number; capacity: number }> {
    const hit = this.typeInfoCache.get(typeId);
    if (hit) return hit;
    const { data } = await this.esi.request<{ volume?: number; packaged_volume?: number; capacity?: number }>(
      `/universe/types/${typeId}`,
    );
    const volume = data.volume ?? 0;
    const v = { volume, packagedVolume: data.packaged_volume ?? volume, capacity: data.capacity ?? 0 };
    this.typeInfoCache.set(typeId, v);
    return v;
  }

  async schematic(schematicId: number): Promise<{ name: string; cycleTime: number }> {
    const hit = this.schematicCache.get(schematicId);
    if (hit) return hit;
    const { data } = await this.esi.request<{ schematic_name: string; cycle_time: number }>(
      `/universe/schematics/${schematicId}`,
    );
    const v = { name: data.schematic_name, cycleTime: data.cycle_time };
    this.schematicCache.set(schematicId, v);
    return v;
  }
}
