import type { CharacterRecord } from "./config.js";
import { type SimRoute, simulateColony, snapshotTime } from "./piSim.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, type JitaQuote, authOpts, findCharacters, hoursUntil, jitaQuotes, round } from "./tools.js";

/**
 * Planetary Interaction tools.
 *
 *   GET /characters/{character_id}/planets              (esi-planets.manage_planets.v1)
 *   GET /characters/{character_id}/planets/{planet_id}  pins[] with contents / extractor_details / factory_details
 */

interface Colony {
  planet_id: number;
  planet_type: string;
  solar_system_id: number;
  upgrade_level: number;
  num_pins: number;
  last_update: string;
}

interface Pin {
  pin_id: number;
  type_id: number;
  schematic_id?: number;
  expiry_time?: string;
  install_time?: string;
  last_cycle_start?: string;
  contents?: { type_id: number; amount: number }[];
  extractor_details?: { product_type_id?: number; cycle_time?: number; qty_per_cycle?: number; heads: unknown[] };
  factory_details?: { schematic_id: number };
}

interface ColonyData {
  colony: Colony;
  system: string;
  planet: string;
  pins: Pin[];
  routes: SimRoute[];
}

const PI_NOTE = "ESI only recalculates colonies when they are viewed in the game client; last_update shows when that was.";

const isExtractor = (p: Pin) => !!p.extractor_details;
const isFactory = (p: Pin) => !!(p.factory_details || p.schematic_id);
/** Launchpads, storage facilities and command centers: everything that is neither extractor nor factory. */
const isStorage = (p: Pin) => !isExtractor(p) && !isFactory(p);

/** Fetches every colony of one character with its pin layout, planet and system names. */
async function loadColonies(ctx: Context, c: CharacterRecord): Promise<ColonyData[]> {
  const opts = authOpts(ctx, c);
  const { data: colonies } = await ctx.esi.request<Colony[]>(`/characters/${c.id}/planets`, opts);
  const systems = await ctx.names.names(colonies.map((col) => col.solar_system_id));
  return Promise.all(
    colonies.map(async (colony) => {
      const [{ data: layout }, planet] = await Promise.all([
        ctx.esi.request<{ pins: Pin[]; routes?: SimRoute[] }>(`/characters/${c.id}/planets/${colony.planet_id}`, opts),
        ctx.names.planet(colony.planet_id),
      ]);
      return { colony, system: systems.get(colony.solar_system_id)!, planet: planet.name, pins: layout.pins ?? [], routes: layout.routes ?? [] };
    }),
  );
}

/** Per-type totals of storage pin contents, largest amount first. */
function storageTotals(pins: Pin[]): { type_id: number; amount: number }[] {
  const byType = new Map<number, number>();
  for (const p of pins.filter(isStorage)) {
    for (const item of p.contents ?? []) byType.set(item.type_id, (byType.get(item.type_id) ?? 0) + item.amount);
  }
  return [...byType].map(([type_id, amount]) => ({ type_id, amount })).sort((a, b) => b.amount - a.amount);
}

function extractorProductIds(cols: ColonyData[]): number[] {
  return cols.flatMap((d) => d.pins.filter(isExtractor).map((p) => p.extractor_details!.product_type_id)).filter((x): x is number => !!x);
}

// ---- pi_colonies -------------------------------------------------------------------

export async function piColonies(ctx: Context, character?: string, withValue = false) {
  const chars = await findCharacters(ctx, character);
  const now = Date.now();

  const loaded = await Promise.all(
    chars.map(async (c) => {
      try {
        return { c, cols: await loadColonies(ctx, c) };
      } catch (err) {
        return { c, error: (err as Error).message };
      }
    }),
  );

  const allCols = loaded.flatMap((l) => l.cols ?? []);
  const storageIds = allCols.flatMap((d) => storageTotals(d.pins).map((s) => s.type_id));
  const typeNames = await ctx.names.names([...extractorProductIds(allCols), ...storageIds]);
  // One order-book request per distinct type across all characters.
  const quotes = withValue ? await jitaQuotes(ctx, storageIds) : new Map<number, JitaQuote | Error>();
  const priceErrors = [...quotes]
    .filter((e): e is [number, Error] => e[1] instanceof Error)
    .map(([id, err]) => ({ item: typeNames.get(id), error: err.message }));

  const results = await Promise.all(
    loaded.map(async ({ c, cols, error }) => {
      if (!cols) return { character: c.name, error: error! };
      let charSell = 0;
      let charBuy = 0;
      const colonies = await Promise.all(
        cols.map(async ({ colony: col, system, planet, pins }) => {
          const extractors = pins.filter(isExtractor).map((p) => {
            const d = p.extractor_details!;
            const expiry = p.expiry_time ? Date.parse(p.expiry_time) : null;
            return {
              product: d.product_type_id ? typeNames.get(d.product_type_id) : null,
              expiry_time: p.expiry_time ?? null,
              expiry_time_local: toLocal(p.expiry_time),
              expired: expiry !== null ? expiry <= now : null,
              hours_left: p.expiry_time ? hoursUntil(p.expiry_time, now) : null,
              heads: d.heads?.length ?? 0,
              cycle_time_s: d.cycle_time ?? null,
              qty_per_cycle: d.qty_per_cycle ?? null,
            };
          });

          const bySchematic = new Map<number, number>();
          for (const p of pins.filter(isFactory)) {
            const sid = p.factory_details?.schematic_id ?? p.schematic_id!;
            bySchematic.set(sid, (bySchematic.get(sid) ?? 0) + 1);
          }
          const factories = await Promise.all(
            [...bySchematic].map(async ([sid, count]) => {
              const s = await ctx.names.schematic(sid);
              return { product: s.name, count, cycle_time_s: s.cycleTime };
            }),
          );

          let colSell = 0;
          let colBuy = 0;
          const storage = storageTotals(pins).map(({ type_id, amount }) => {
            const row = { item: typeNames.get(type_id)!, amount };
            if (!withValue) return row;
            const q = quotes.get(type_id);
            const sell = q && !(q instanceof Error) ? q.sell_min : null;
            const buy = q && !(q instanceof Error) ? q.buy_max : null;
            const sellValue = sell !== null ? round(sell * amount) : null;
            const buyValue = buy !== null ? round(buy * amount) : null;
            colSell += sellValue ?? 0;
            colBuy += buyValue ?? 0;
            return { ...row, jita_sell: sell, jita_buy: buy, sell_value: sellValue, buy_value: buyValue };
          });
          charSell += colSell;
          charBuy += colBuy;

          return {
            system,
            planet,
            planet_type: col.planet_type,
            upgrade_level: col.upgrade_level,
            last_update: col.last_update,
            last_update_local: toLocal(col.last_update),
            extractors,
            factories,
            storage,
            ...(withValue && { storage_sell_value: round(colSell), storage_buy_value: round(colBuy) }),
          };
        }),
      );
      return {
        character: c.name,
        colonies,
        ...(withValue && { storage_sell_value: round(charSell), storage_buy_value: round(charBuy) }),
      };
    }),
  );

  return {
    note: PI_NOTE,
    timezone: localTimeZone(),
    ...(withValue && {
      price_note: "Values use Jita 4-4 unit prices (lowest sell / highest buy); null when there is no order on that side.",
      ...(priceErrors.length > 0 && { price_errors: priceErrors }),
    }),
    characters: results,
  };
}

// ---- pi_storage --------------------------------------------------------------------

/**
 * Fill level of every non-empty launchpad / storage facility / command center, fullest first.
 * One row per structure: a colony's total says nothing about whether one of its structures is
 * full. Amounts are ESI's last recalculation (last_update), not projected to now. Structures
 * below minFillPercent are left out; ones with an unknown fill level are always kept.
 */
export async function piStorage(ctx: Context, character?: string, minFillPercent = 0) {
  const chars = await findCharacters(ctx, character);
  const loaded = await Promise.all(
    chars.map(async (c) => {
      try {
        const cols = await loadColonies(ctx, c);
        const stored = cols.flatMap((d) => d.pins.filter((p) => isStorage(p) && p.contents?.length).map((pin) => ({ d, pin })));
        const ids = [...new Set(stored.flatMap(({ pin }) => [pin.type_id, ...pin.contents!.map((i) => i.type_id)]))];
        const [names, infos] = await Promise.all([
          ctx.names.names(ids),
          Promise.all(ids.map(async (id) => [id, await ctx.names.typeInfo(id)] as const)),
        ]);
        const info = new Map(infos);
        const rows = stored.map(({ d, pin }) => {
          const used = pin.contents!.reduce((sum, i) => sum + i.amount * info.get(i.type_id)!.volume, 0);
          const capacity = info.get(pin.type_id)!.capacity;
          return {
            character: c.name,
            system: d.system,
            planet: d.planet,
            structure: names.get(pin.type_id)!,
            used_m3: round(used),
            capacity_m3: capacity || null,
            fill_percent: capacity ? Math.round((used / capacity) * 1000) / 10 : null,
            contents: pin.contents!.map((i) => ({ item: names.get(i.type_id)!, amount: i.amount })).sort((a, b) => b.amount - a.amount),
            last_update: d.colony.last_update,
            last_update_local: toLocal(d.colony.last_update),
          };
        });
        return { c, rows };
      } catch (err) {
        return { c, error: (err as Error).message };
      }
    }),
  );
  const structures = loaded
    .flatMap((l) => l.rows ?? [])
    .filter((s) => s.fill_percent === null || s.fill_percent >= minFillPercent)
    .sort((a, b) => (b.fill_percent ?? -1) - (a.fill_percent ?? -1));
  const errors = loaded.filter((l) => l.error).map((l) => ({ character: l.c.name, error: l.error! }));
  return {
    note: PI_NOTE,
    timezone: localTimeZone(),
    min_fill_percent: minFillPercent,
    count: structures.length,
    structures,
    ...(errors.length > 0 && { errors }),
  };
}

// ---- pi_forecast -------------------------------------------------------------------

export const DEFAULT_FORECAST_HOURS = 72;
export const MAX_FORECAST_HOURS = 14 * 24;

const isoTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
/** UTC field plus its _local twin for an optional moment. */
const timePair = <K extends string>(key: K, ms: number | null) => {
  const iso = ms === null ? null : isoTime(ms);
  return { [key]: iso, [`${key}_local`]: toLocal(iso) } as Record<K | `${K}_local`, string | null>;
};

/**
 * Plays every colony forward from its last ESI snapshot (piSim.ts): estimated storage fill now,
 * when each structure gets full, when extraction and production end. Colonies whose storage
 * gets full first come first.
 */
export async function piForecast(ctx: Context, character?: string, hours = DEFAULT_FORECAST_HOURS, now = Date.now()) {
  const chars = await findCharacters(ctx, character);
  const horizon = Math.min(Math.max(hours, 1), MAX_FORECAST_HOURS);
  const until = now + horizon * 3_600_000;

  const loaded = await Promise.all(
    chars.map(async (c) => {
      try {
        const cols = await loadColonies(ctx, c);
        const storeTypes = cols.flatMap((d) => d.pins.filter(isStorage).map((p) => p.type_id));
        const goods = cols.flatMap((d) => [
          ...d.routes.map((r) => r.content_type_id),
          ...d.pins.flatMap((p) => (p.contents ?? []).map((i) => i.type_id)),
        ]);
        const ids = [...new Set([...storeTypes, ...goods])];
        const [names, infos] = await Promise.all([
          ctx.names.names(ids),
          Promise.all(ids.map(async (id) => [id, await ctx.names.typeInfo(id)] as const)),
        ]);
        const info = new Map(infos);
        const name = (id: number) => names.get(id) ?? `#${id}`;
        const items = (m: Map<number, number>) =>
          [...m].map(([id, amount]) => ({ item: name(id), amount })).sort((a, b) => b.amount - a.amount);

        const rows = cols.map(({ colony, system, planet, pins, routes }) => {
          const start = snapshotTime(colony.last_update, pins, now);
          const sim = simulateColony({
            pins,
            routes,
            start,
            now,
            until,
            volume: (id) => info.get(id)?.volume ?? 0,
            capacity: (id) => info.get(id)?.capacity ?? 0,
          });
          const percent = (used: number, capacity: number) => (capacity ? round((used / capacity) * 100, 1) : null);
          const structures = sim.storages
            .filter((s) => s.usedStart > 0 || s.usedNow > 0 || s.usedEnd > 0)
            .map((s) => ({
              pin_id: s.pin_id,
              structure: name(s.type_id),
              fill_percent_snapshot: percent(s.usedStart, s.capacity),
              fill_percent_now: percent(s.usedNow, s.capacity),
              fill_percent_end: percent(s.usedEnd, s.capacity),
              ...timePair("full_at", s.fullAt),
              hours_until_full: s.fullAt === null ? null : round((s.fullAt - now) / 3_600_000, 1),
              contents_now: items(s.contentsNow),
            }))
            .sort((a, b) => (b.fill_percent_now ?? -1) - (a.fill_percent_now ?? -1));
          const expiries = pins.filter((p) => isExtractor(p) && p.expiry_time).map((p) => Date.parse(p.expiry_time!));
          const fullTimes = sim.storages.flatMap((s) => (s.fullAt === null ? [] : [s.fullAt]));
          return {
            character: c.name,
            system,
            planet,
            planet_id: colony.planet_id,
            ...timePair("as_of", start),
            ...timePair("extraction_ends", expiries.length ? Math.max(...expiries) : null),
            ...timePair("production_ends", sim.productionEnds),
            stopped_now: sim.stoppedNow,
            ...timePair("first_full_at", fullTimes.length ? Math.min(...fullTimes) : null),
            lost_by_now: items(sim.lostByNow),
            lost_by_end: items(sim.lostByEnd),
            structures,
            ...(sim.unknownSchematics.length > 0 && {
              warning: `Factories with unknown schematics (${sim.unknownSchematics.join(", ")}) were left out; the estimate is incomplete.`,
            }),
          };
        });
        return { c, rows };
      } catch (err) {
        return { c, error: (err as Error).message };
      }
    }),
  );

  const time = (iso: string | null) => (iso ? Date.parse(iso) : Infinity);
  const colonies = loaded
    .flatMap((l) => l.rows ?? [])
    .sort((a, b) => time(a.first_full_at) - time(b.first_full_at) || time(a.production_ends) - time(b.production_ends) || 0);
  const errors = loaded.filter((l) => l.error).map((l) => ({ character: l.c.name, error: l.error! }));
  return {
    note:
      "Estimates: each colony is simulated from its last ESI snapshot (as_of) with the game's extraction formula and its routes. Anything done in the game since then is unknown. full_at is the first time something did not fit; what does not fit is lost. production_ends is when the last factory cycle finishes, null if factories still run at the end of the forecast.",
    timezone: localTimeZone(),
    forecast_hours: horizon,
    ...timePair("forecast_end", until),
    count: colonies.length,
    colonies,
    ...(errors.length > 0 && { errors }),
  };
}

// ---- stock totals (pi commitment) ---------------------------------------------------

/**
 * Simulated amount of every commodity in one character's storage structures, by type id:
 * now, and at `until` if nothing is touched in the game before then.
 */
export async function piStockTotals(ctx: Context, c: CharacterRecord, until: number, now = Date.now()) {
  const cols = await loadColonies(ctx, c);
  const ids = [
    ...new Set(
      cols.flatMap((d) => [
        ...d.pins.filter(isStorage).map((p) => p.type_id),
        ...d.routes.map((r) => r.content_type_id),
        ...d.pins.flatMap((p) => (p.contents ?? []).map((i) => i.type_id)),
      ]),
    ),
  ];
  const info = new Map(await Promise.all(ids.map(async (id) => [id, await ctx.names.typeInfo(id)] as const)));
  const totals = { now: new Map<number, number>(), end: new Map<number, number>() };
  const add = (m: Map<number, number>, from: Map<number, number>) => {
    for (const [id, n] of from) m.set(id, (m.get(id) ?? 0) + n);
  };
  for (const { colony, pins, routes } of cols) {
    const sim = simulateColony({
      pins,
      routes,
      start: snapshotTime(colony.last_update, pins, now),
      now,
      until: Math.max(until, now),
      volume: (id) => info.get(id)?.volume ?? 0,
      capacity: (id) => info.get(id)?.capacity ?? 0,
    });
    for (const s of sim.storages) {
      add(totals.now, s.contentsNow);
      add(totals.end, s.contentsEnd);
    }
  }
  return totals;
}

// ---- pi_expiring -------------------------------------------------------------------

export async function piExpiring(ctx: Context, withinHours = 24, character?: string) {
  const chars = await findCharacters(ctx, character);
  const now = Date.now();

  const loaded = await Promise.all(
    chars.map(async (c) => {
      try {
        return { c, cols: await loadColonies(ctx, c) };
      } catch (err) {
        return { c, error: (err as Error).message };
      }
    }),
  );
  const typeNames = await ctx.names.names(extractorProductIds(loaded.flatMap((l) => l.cols ?? [])));

  const extractors: {
    character: string;
    system: string;
    planet: string;
    product: string | null;
    expiry_time: string;
    expiry_time_local: string;
    hours_left: number;
    expired: boolean;
  }[] = [];
  const idle: {
    character: string;
    system: string;
    planet: string;
    reason: string;
    last_update: string;
    last_update_local: string | null;
  }[] = [];

  for (const { c, cols } of loaded) {
    for (const { colony, system, planet, pins } of cols ?? []) {
      const ex = pins.filter(isExtractor);
      const running = ex.filter((p) => p.expiry_time);
      if (!running.length) {
        idle.push({
          character: c.name,
          system,
          planet,
          reason: ex.length ? "extractors have no expiry_time (no program running)" : "no extractors installed",
          last_update: colony.last_update,
          last_update_local: toLocal(colony.last_update),
        });
        continue;
      }
      for (const p of running) {
        const hoursLeft = hoursUntil(p.expiry_time!, now);
        if (hoursLeft > withinHours) continue;
        const pid = p.extractor_details!.product_type_id;
        extractors.push({
          character: c.name,
          system,
          planet,
          product: pid ? typeNames.get(pid)! : null,
          expiry_time: p.expiry_time!,
          expiry_time_local: toLocal(p.expiry_time)!,
          hours_left: hoursLeft,
          expired: Date.parse(p.expiry_time!) <= now,
        });
      }
    }
  }
  extractors.sort((a, b) => Date.parse(a.expiry_time) - Date.parse(b.expiry_time));

  const errors = loaded.filter((l) => l.error).map((l) => ({ character: l.c.name, error: l.error! }));
  return {
    note: PI_NOTE,
    timezone: localTimeZone(),
    within_hours: withinHours,
    count: extractors.length,
    extractors,
    idle_colonies: idle,
    ...(errors.length > 0 && { errors }),
  };
}
