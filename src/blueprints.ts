import { type Asset, SCOPE, rootLocation, structureAccess } from "./character.js";
import type { CharacterRecord, Scope } from "./config.js";
import { type Context, authOpts, findCharacters, requireScope } from "./tools.js";

/**
 * blueprints: GET /characters/{id}/blueprints (esi-characters.read_blueprints.v1, X-Pages).
 *
 * ESI encodes the blueprint kind in `quantity`: -1 a single original (BPO), -2 a copy (BPC),
 * a positive number a stack of that many originals. `runs` is -1 for originals.
 * `location_id` may be a container or ship; with esi-assets.read_assets.v1 the blueprint is
 * attributed to the station / structure that holds it, like the assets tool does.
 */

export const BLUEPRINT_SCOPE: Scope = "esi-characters.read_blueprints.v1";
export const BLUEPRINT_ROW_LIMIT = 200;
export const BLUEPRINT_KINDS = ["original", "copy"] as const;
export type BlueprintKind = (typeof BLUEPRINT_KINDS)[number];

export interface EsiBlueprint {
  item_id: number;
  location_flag: string;
  location_id: number;
  material_efficiency: number;
  quantity: number;
  runs: number;
  time_efficiency: number;
  type_id: number;
}

interface Row {
  blueprint: string;
  kind: BlueprintKind;
  runs: number | null;
  me: number;
  te: number;
  count: number;
  loc: number;
  container: string | null;
}

/** All blueprints of one character; throws when the scope is missing. */
export function loadBlueprints(ctx: Context, c: CharacterRecord): Promise<EsiBlueprint[]> {
  requireScope(c, BLUEPRINT_SCOPE);
  return ctx.esi.getAllPages<EsiBlueprint>(`/characters/${c.id}/blueprints`, authOpts(ctx, c));
}

export const blueprintKind = (b: Pick<EsiBlueprint, "quantity">): BlueprintKind => (b.quantity === -2 ? "copy" : "original");

export async function blueprints(ctx: Context, character?: string, search?: string, kind?: BlueprintKind) {
  const chars = await findCharacters(ctx, character);
  const q = search?.trim().toLowerCase() || undefined;

  const loaded = await Promise.all(
    chars.map(async (c) => {
      try {
        const [bps, items] = await Promise.all([
          loadBlueprints(ctx, c),
          // Optional: only used to find the station / structure around containers and ships.
          c.scopes.includes(SCOPE.assets)
            ? ctx.esi.getAllPages<Asset>(`/characters/${c.id}/assets`, authOpts(ctx, c)).catch(() => null)
            : Promise.resolve(null),
        ]);
        return { c, bps, items };
      } catch (err) {
        return { c, error: (err as Error).message ?? String(err) };
      }
    }),
  );

  let budget = BLUEPRINT_ROW_LIMIT;
  let totalRows = 0;
  const characters = [];
  for (const { c, bps, items, error } of loaded) {
    if (!bps) {
      characters.push({ character: c.name, error: error! });
      continue;
    }
    const byItem = items ? new Map(items.map((a) => [a.item_id, a])) : null;
    const parentTypes = bps.map((b) => (byItem?.get(b.location_id)?.type_id));
    const typeNames = await ctx.names.names([
      ...bps.map((b) => b.type_id),
      ...parentTypes.filter((x): x is number => x !== undefined),
    ]);

    let originals = 0;
    let copies = 0;
    const rows = new Map<string, Row>();
    bps.forEach((b, i) => {
      const name = typeNames.get(b.type_id)!;
      const k = blueprintKind(b);
      if (q && !name.toLowerCase().includes(q)) return;
      if (kind && k !== kind) return;
      const n = b.quantity > 0 ? b.quantity : 1;
      if (k === "copy") copies += n;
      else originals += n;
      const self = byItem?.get(b.item_id);
      const loc = self && byItem ? rootLocation(self, byItem) : b.location_id;
      const container = parentTypes[i] !== undefined ? typeNames.get(parentTypes[i]!)! : null;
      const runs = k === "copy" ? b.runs : null;
      const key = [b.type_id, k, runs, b.material_efficiency, b.time_efficiency, loc, container].join("|");
      const row = rows.get(key) ?? { blueprint: name, kind: k, runs, me: b.material_efficiency, te: b.time_efficiency, count: 0, loc, container };
      row.count += n;
      rows.set(key, row);
    });

    const sorted = [...rows.values()].sort(
      (a, b) =>
        a.blueprint.localeCompare(b.blueprint) ||
        a.kind.localeCompare(b.kind) ||
        (b.runs ?? 0) - (a.runs ?? 0) ||
        b.me - a.me ||
        b.te - a.te ||
        a.loc - b.loc ||
        (a.container ?? "").localeCompare(b.container ?? ""),
    );
    totalRows += sorted.length;
    const kept = sorted.slice(0, Math.max(budget, 0));
    budget -= kept.length;
    const locations = await ctx.names.locations(
      kept.map((r) => r.loc),
      await structureAccess(ctx, c),
    );
    characters.push({
      character: c.name,
      originals,
      copies,
      rows: sorted.length,
      blueprints: kept.map((r) => ({
        blueprint: r.blueprint,
        kind: r.kind,
        runs: r.runs,
        me: r.me,
        te: r.te,
        count: r.count,
        location: locations.get(r.loc)!,
        ...(r.container && { container: r.container }),
      })),
      ...(kept.length < sorted.length && { truncated: true }),
      ...(!items && { location_note: "Without esi-assets.read_assets.v1 (or if assets failed) the location is the container or ship the blueprint is in, not its station." }),
    });
  }

  const shown = BLUEPRINT_ROW_LIMIT - budget;
  return {
    search: search ?? null,
    kind: kind ?? null,
    row_limit: BLUEPRINT_ROW_LIMIT,
    rows_shown: shown,
    total_rows: totalRows,
    note: "kind original = BPO (runs null: unlimited), copy = BPC with runs left per copy. me / te are material / time efficiency in percent. Identical blueprints in the same place are one row with count.",
    ...(shown < totalRows && { truncated: true }),
    characters,
  };
}
