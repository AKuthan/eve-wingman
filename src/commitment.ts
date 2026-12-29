import { CONTRACT_SCOPE, contracts } from "./buyback.js";
import { type Asset, SCOPE } from "./character.js";
import type { AppConfig, CharacterRecord } from "./config.js";
import { piStockTotals } from "./pi.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, authOpts, round } from "./tools.js";

/**
 * Weekly delivery commitment (`eve-wingman commitment set`, dashboard PI tab).
 *
 * For every promised item: what this week's contracts already hold, what lies in the
 * characters' hangars, what is in PI storage now, and what PI storage will hold at the
 * end of the week if nothing is touched in the game (piSim.ts). A week runs from Monday
 * 00:00 to the next Monday 00:00 in the local time zone.
 *
 * Read-only: /characters/{id}/assets, /characters/{id}/planets and the contracts tool.
 */

export type Commitment = NonNullable<AppConfig["commitment"]>;

export const MAX_COMMITMENT_ITEMS = 30;
const PI_SCOPE = "esi-planets.manage_planets.v1";
const DAY_MS = 86_400_000;

/** Start and end (epoch ms) of the local week that contains `now`. */
export function weekBounds(now = Date.now(), zone = localTimeZone()) {
  const local = toLocal(new Date(now).toISOString(), zone)!; // 2026-12-29T14:03:00+03:00
  const [y, m, d] = local.slice(0, 10).split("-").map(Number);
  const sinceMonday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  const off = local.slice(19);
  const offMs = (off[0] === "-" ? -1 : 1) * (Number(off.slice(1, 3)) * 60 + Number(off.slice(4, 6))) * 60_000;
  const start = Date.UTC(y, m - 1, d - sinceMonday) - offMs;
  return { start, end: start + 7 * DAY_MS };
}

/** Parses `--item "Water=26880"` values; throws on a bad one. */
export function parseCommitmentItems(values: string[]): Commitment["items"] {
  const items = values.map((v) => {
    const at = v.lastIndexOf("=");
    const item = at < 0 ? "" : v.slice(0, at).trim();
    const digits = at < 0 ? "" : v.slice(at + 1).replace(/[\s._,]/g, "");
    const quantity = /^\d+$/.test(digits) ? Number(digits) : NaN;
    if (!item || !Number.isInteger(quantity) || quantity <= 0) throw new Error(`--item must look like "Water=26880" (got "${v}")`);
    return { item, quantity };
  });
  if (items.length > MAX_COMMITMENT_ITEMS) throw new Error(`At most ${MAX_COMMITMENT_ITEMS} items`);
  const names = items.map((i) => i.item.toLowerCase());
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new Error(`"${twice}" is listed twice`);
  return items;
}

export type CommitmentStatus = "delivered" | "contracted" | "ready" | "on_planets" | "on_track" | "short" | "unknown_item";

const isoTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

export async function piCommitment(ctx: Context, cfg: Commitment | undefined, now = Date.now()) {
  if (!cfg?.items?.length) return { configured: false as const };
  const { start, end } = weekBounds(now);
  const excluded = new Set((cfg.exclude ?? []).map((n) => n.trim().toLowerCase()));
  const all = await ctx.characters();
  const chars = all.filter((c) => !excluded.has(c.name.toLowerCase()));
  const errors: { source: "planets" | "hangar" | "contracts" | "items"; character?: string; error: string }[] = [];
  /** Characters a source could not be read for because their login lacks the scope. */
  const notCounted = { planets: [] as string[], hangar: [] as string[], contracts: [] as string[] };

  const resolved = await ctx.names.typeIds(cfg.items.map((i) => i.item)).catch((err: Error) => {
    errors.push({ source: "items", error: err.message });
    return new Map<string, { id: number; name: string } | null>();
  });
  const typeOf = (item: string) => resolved.get(item.trim()) ?? null;

  const planetsNow = new Map<number, number>();
  const planetsEnd = new Map<number, number>();
  const hangar = new Map<number, number>();
  const bump = <K>(m: Map<K, number>, key: K, n: number) => m.set(key, (m.get(key) ?? 0) + n);
  const withScope = (scope: string, bucket: string[]) => (c: CharacterRecord) => {
    if (c.scopes.includes(scope)) return true;
    bucket.push(c.name);
    return false;
  };

  await Promise.all([
    ...chars.filter(withScope(PI_SCOPE, notCounted.planets)).map(async (c) => {
      try {
        const t = await piStockTotals(ctx, c, end, now);
        for (const [id, n] of t.now) bump(planetsNow, id, n);
        for (const [id, n] of t.end) bump(planetsEnd, id, n);
      } catch (err) {
        errors.push({ source: "planets", character: c.name, error: (err as Error).message });
      }
    }),
    ...chars.filter(withScope(SCOPE.assets, notCounted.hangar)).map(async (c) => {
      try {
        for (const a of await ctx.esi.getAllPages<Asset>(`/characters/${c.id}/assets`, authOpts(ctx, c))) bump(hangar, a.type_id, a.quantity);
      } catch (err) {
        errors.push({ source: "hangar", character: c.name, error: (err as Error).message });
      }
    }),
  ]);

  // Contracts issued this week by the counted characters: finished = delivered, still open = in a contract.
  const delivered = new Map<string, number>();
  const inContract = new Map<string, number>();
  const contractIds: number[] = [];
  const withContracts = chars.filter(withScope(CONTRACT_SCOPE, notCounted.contracts));
  if (withContracts.length) {
    try {
      const r = await contracts(ctx, { days: 8, counterparty: cfg.to });
      const seen = new Set<number>();
      for (const c of r.characters) {
        if (!withContracts.some((w) => w.name === c.character)) continue;
        if ("error" in c) {
          errors.push({ source: "contracts", character: c.character, error: String(c.error) });
          continue;
        }
        for (const k of c.contracts) {
          const row = k as typeof k & { expired?: boolean; items?: { item: string; quantity: number; requested?: boolean; blueprint_copy?: boolean }[] };
          if (row.type !== "item_exchange" || row.role !== "issuer" || row.state === "failed" || row.expired) continue;
          if (Date.parse(row.date_issued) < start || seen.has(row.contract_id)) continue;
          seen.add(row.contract_id);
          let counted = false;
          for (const i of row.items ?? []) {
            if (i.requested || i.blueprint_copy) continue;
            bump(row.state === "finished" ? delivered : inContract, i.item.toLowerCase(), i.quantity);
            counted = true;
          }
          if (counted) contractIds.push(row.contract_id);
        }
      }
    } catch (err) {
      errors.push({ source: "contracts", error: (err as Error).message });
    }
  }

  const items = cfg.items.map(({ item, quantity }) => {
    const type = typeOf(item);
    if (!type) return { item, quantity, status: "unknown_item" as CommitmentStatus };
    const key = type.name.toLowerCase();
    const done = delivered.get(key) ?? 0;
    const open = inContract.get(key) ?? 0;
    const inHangar = hangar.get(type.id) ?? 0;
    const onPlanets = Math.floor(planetsNow.get(type.id) ?? 0);
    const onPlanetsEnd = Math.floor(planetsEnd.get(type.id) ?? 0);
    const have = done + open + inHangar + onPlanets;
    const projected = done + open + inHangar + onPlanetsEnd;
    const status: CommitmentStatus =
      done >= quantity ? "delivered"
      : done + open >= quantity ? "contracted"
      : done + open + inHangar >= quantity ? "ready"
      : have >= quantity ? "on_planets"
      : projected >= quantity ? "on_track"
      : "short";
    return {
      item: type.name,
      quantity,
      delivered: done,
      in_contract: open,
      in_hangar: inHangar,
      on_planets: onPlanets,
      on_planets_week_end: onPlanetsEnd,
      have,
      projected,
      missing: Math.max(0, quantity - have),
      missing_projected: Math.max(0, quantity - projected),
      status,
    };
  });

  return {
    configured: true as const,
    ...(cfg.label && { label: cfg.label }),
    ...(cfg.to && { to: cfg.to }),
    timezone: localTimeZone(),
    week_start: isoTime(start),
    week_start_local: toLocal(isoTime(start)),
    week_end: isoTime(end),
    week_end_local: toLocal(isoTime(end)),
    hours_left: round((end - now) / 3_600_000, 1),
    characters: chars.map((c) => c.name),
    excluded: all.filter((c) => excluded.has(c.name.toLowerCase())).map((c) => c.name),
    items,
    contracts_counted: contractIds.length,
    ...(Object.values(notCounted).some((l) => l.length) && { not_counted: notCounted }),
    ...(errors.length > 0 && { errors }),
    note:
      "Week: Monday 00:00 to Monday 00:00 local time. delivered / in_contract: item exchange contracts the counted characters issued this week" +
      (cfg.to ? ` to a party whose name contains "${cfg.to}"` : "") +
      " (finished / still open). in_hangar: every stack of the item among the characters' assets, wherever it is. on_planets: PI storage now, simulated from the last time each colony was viewed in the game; on_planets_week_end: the same at the end of the week if nothing is touched (extractors that end before then are not restarted, goods are not hauled). have = delivered + in_contract + in_hangar + on_planets; projected uses on_planets_week_end. status: delivered, contracted, ready (enough in hangars), on_planets (enough once hauled), on_track (enough by the end of the week), short.",
  };
}
