import type { CharacterRecord, Scope } from "./config.js";
import type { StructureAccess } from "./names.js";
import { localTimeZone, toLocal } from "./time.js";
import { compareOrder } from "./orderCompare.js";
import {
  type Context,
  type MarketOrder,
  authOpts,
  findCharacters,
  hoursUntil,
  PLEX_TYPE_ID,
  marketRegionId,
  perCharacter,
  regionOrderBook,
  requireScope,
  round,
} from "./tools.js";

/**
 * Character tools for the scopes added in v2 (all read-only):
 *
 *   GET /characters/{id}/skillqueue        esi-skills.read_skillqueue.v1
 *   GET /characters/{id}/wallet            esi-wallet.read_character_wallet.v1   (plain number)
 *   GET /characters/{id}/orders            esi-markets.read_character_orders.v1
 *   GET /characters/{id}/assets            esi-assets.read_assets.v1             (X-Pages)
 *   GET /characters/{id}/industry/jobs     esi-industry.read_character_jobs.v1
 *   GET /universe/structures/{id}          esi-universe.read_structures.v1       (via NameResolver)
 */

export const SCOPE: Record<string, Scope> = {
  skillqueue: "esi-skills.read_skillqueue.v1",
  wallet: "esi-wallet.read_character_wallet.v1",
  orders: "esi-markets.read_character_orders.v1",
  assets: "esi-assets.read_assets.v1",
  industry: "esi-industry.read_character_jobs.v1",
  structures: "esi-universe.read_structures.v1",
};

/**
 * Characters whose tokens may read player-structure names for `c`'s data: `c` itself first,
 * then the other logged-in characters, in login order. Only characters with
 * esi-universe.read_structures.v1 are included (no request is made with the others).
 */
export async function structureAccess(ctx: Context, c: CharacterRecord): Promise<StructureAccess[]> {
  const others = (await ctx.characters()).filter((o) => o.id !== c.id);
  return [c, ...others]
    .filter((x) => x.scopes.includes(SCOPE.structures))
    .map((x) => ({ key: x.id, token: () => ctx.token(x.id) }));
}

const DAY_MS = 86_400_000;

// ---- skill_queue -------------------------------------------------------------------

interface QueueEntry {
  skill_id: number;
  queue_position: number;
  finished_level: number;
  start_date?: string;
  finish_date?: string;
  level_start_sp?: number;
  level_end_sp?: number;
  training_start_sp?: number;
}

export async function skillQueue(ctx: Context, character?: string) {
  const now = Date.now();
  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, SCOPE.skillqueue);
    const { data } = await ctx.esi.request<QueueEntry[]>(`/characters/${c.id}/skillqueue`, authOpts(ctx, c));
    // Entries finished in the past are done but not yet applied to /skills (applied on next login).
    const queue = data
      .filter((e) => !e.finish_date || Date.parse(e.finish_date) > now)
      .sort((a, b) => a.queue_position - b.queue_position);
    const names = await ctx.names.names(queue.map((e) => e.skill_id));
    const paused = queue.length > 0 && !queue[0].finish_date;
    const cur = queue[0];
    const last = queue[queue.length - 1];
    return {
      empty: queue.length === 0,
      paused,
      current: cur
        ? {
            skill: names.get(cur.skill_id)!,
            target_level: cur.finished_level,
            finish_date: cur.finish_date ?? null,
            finish_date_local: toLocal(cur.finish_date),
            hours_left: cur.finish_date ? hoursUntil(cur.finish_date, now) : null,
          }
        : null,
      queue_finish_date: !paused && last?.finish_date ? last.finish_date : null,
      queue_finish_date_local: !paused ? toLocal(last?.finish_date) : null,
      queue_hours_left: !paused && last?.finish_date ? hoursUntil(last.finish_date, now) : null,
      queue_length: queue.length,
      queue: queue.map((e) => ({ skill: names.get(e.skill_id)!, level: e.finished_level,
        finish_date: e.finish_date ?? null,
        finish_date_local: toLocal(e.finish_date),
      })),
    };
  });
  return {
    timezone: localTimeZone(),
    note: "Skills whose finish_date has passed are omitted (ESI applies them to the skill list on the next login). A queue without finish dates is paused.",
    characters,
  };
}

// ---- wallet ------------------------------------------------------------------------

export async function wallet(ctx: Context, character?: string) {
  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, SCOPE.wallet);
    const { data } = await ctx.esi.request<number>(`/characters/${c.id}/wallet`, authOpts(ctx, c));
    return { balance: data };
  });
  const total = characters.reduce((a, c) => a + ("balance" in c ? c.balance : 0), 0);
  return { characters, total: round(total) };
}

// ---- market_orders -----------------------------------------------------------------

interface CharacterOrder {
  order_id: number;
  type_id: number;
  location_id: number;
  region_id: number;
  price: number;
  is_buy_order?: boolean;
  volume_remain: number;
  volume_total: number;
  issued: string;
  duration: number;
  range: string;
  escrow?: number;
  min_volume?: number;
  is_corporation: boolean;
}

export async function marketOrders(ctx: Context, character?: string) {
  // One public order-book fetch per region / type pair, shared by all characters.
  const books = new Map<string, Promise<MarketOrder[]>>();
  const publicBook = (regionId: number, typeId: number) => {
    const region = typeId === PLEX_TYPE_ID ? marketRegionId(typeId) : regionId;
    const key = `${region}:${typeId}`;
    let p = books.get(key);
    if (!p) {
      p = regionOrderBook(ctx, region, typeId);
      books.set(key, p);
    }
    return p;
  };

  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, SCOPE.orders);
    const { data } = await ctx.esi.request<CharacterOrder[]>(`/characters/${c.id}/orders`, authOpts(ctx, c));
    const [types, locations] = await Promise.all([
      ctx.names.names(data.map((o) => o.type_id)),
      ctx.names.locations(
        data.map((o) => o.location_id),
        await structureAccess(ctx, c),
      ),
    ]);
    const orders = await Promise.all(
      data.map(async (o) => {
        const isBuy = o.is_buy_order === true;
        const expires = new Date(Date.parse(o.issued) + o.duration * DAY_MS).toISOString().replace(/\.000Z$/, "Z");
        const row = {
          item: types.get(o.type_id)!,
          side: isBuy ? ("buy" as const) : ("sell" as const),
          price: o.price,
          volume_remain: o.volume_remain,
          volume_total: o.volume_total,
          location: locations.get(o.location_id)!,
          issued: o.issued,
          issued_local: toLocal(o.issued),
          expires,
          expires_local: toLocal(expires),
          ...(isBuy && { range: o.range, escrow: o.escrow ?? 0 }),
          ...(o.is_corporation && { is_corporation: true }),
        };
        try {
          const book = await publicBook(o.region_id, o.type_id);
          const own = { order_id: o.order_id, type_id: o.type_id, location_id: o.location_id, price: o.price, is_buy: isBuy };
          return { ...row, ...compareOrder(own, book) };
        } catch (err) {
          return { ...row, best_price: null, outbid: null, compare_error: (err as Error).message };
        }
      }),
    );
    orders.sort((a, b) => a.item.localeCompare(b.item) || a.side.localeCompare(b.side));
    return { count: orders.length, orders };
  });
  return {
    timezone: localTimeZone(),
    note: "Every order is compared with the public order book of its region (cached up to 5 minutes). A sell order competes with the sell orders at the same station / structure; a buy order with the buy orders at the same location, region-wide ones, and wider-than-station ones in the same solar system (orders in other systems with a range in jumps are not counted). outbid true: best_price is the best competing price, outbid_by / outbid_by_percent how far it beats this order, orders_ahead / volume_ahead the competing orders with a better price. An equal price is not an outbid. compare_unavailable: the order is in a player structure whose market is not public, so nothing is known about its competitors. PLEX orders are compared with the global PLEX market wherever they are.",
    characters,
  };
}

// ---- assets ------------------------------------------------------------------------

export interface Asset {
  item_id: number;
  type_id: number;
  location_id: number;
  location_type: "station" | "solar_system" | "item" | "other";
  location_flag: string;
  quantity: number;
  is_singleton: boolean;
  is_blueprint_copy?: boolean;
}

export const ASSET_ROW_LIMIT = 200;

/**
 * Root location of an asset: follows location_id through parent items (containers,
 * ships, ...) that are themselves in the asset list. The root is a station, solar
 * system or a player structure (an item that is not one of the character's assets).
 */
export function rootLocation(asset: Asset, byItem: Map<number, Asset>): number {
  let cur = asset;
  for (let depth = 0; depth < 32 && cur.location_type === "item"; depth++) {
    const parent = byItem.get(cur.location_id);
    if (!parent) break;
    cur = parent;
  }
  return cur.location_id;
}

export async function assets(ctx: Context, character?: string, search?: string) {
  const chars = await findCharacters(ctx, character);
  const q = search?.trim().toLowerCase() || undefined;

  const loaded = await Promise.all(
    chars.map(async (c) => {
      try {
        requireScope(c, SCOPE.assets);
        return { c, items: await ctx.esi.getAllPages<Asset>(`/characters/${c.id}/assets`, authOpts(ctx, c)) };
      } catch (err) {
        return { c, error: (err as Error).message };
      }
    }),
  );

  // Rows are counted across all characters; the output never exceeds ASSET_ROW_LIMIT rows.
  let budget = ASSET_ROW_LIMIT;
  let totalRows = 0;
  const characters = [];
  for (const { c, items, error } of loaded) {
    if (!items) {
      characters.push({ character: c.name, error: error! });
      continue;
    }
    const byItem = new Map(items.map((a) => [a.item_id, a]));
    const roots = new Map(items.map((a) => [a.item_id, rootLocation(a, byItem)]));

    if (!q) {
      const perLoc = new Map<number, { types: Set<number>; quantity: number }>();
      for (const a of items) {
        const loc = roots.get(a.item_id)!;
        const e = perLoc.get(loc) ?? { types: new Set<number>(), quantity: 0 };
        e.types.add(a.type_id);
        e.quantity += a.quantity;
        perLoc.set(loc, e);
      }
      const rows = [...perLoc].sort((a, b) => b[1].quantity - a[1].quantity);
      const kept = rows.slice(0, Math.max(budget, 0));
      budget -= kept.length;
      totalRows += rows.length;
      const names = await ctx.names.locations(
        kept.map(([id]) => id),
        await structureAccess(ctx, c),
      );
      characters.push({
        character: c.name,
        total_items: items.length,
        location_count: rows.length,
        locations: kept.map(([id, e]) => ({ location: names.get(id)!, distinct_types: e.types.size, total_quantity: e.quantity })),
        ...(kept.length < rows.length && { truncated: true }),
      });
      continue;
    }

    // search: match type names, group by root location, aggregate per (type, direct container).
    const parentTypes = items.map((a) => (a.location_type === "item" ? byItem.get(a.location_id)?.type_id : undefined));
    const typeNames = await ctx.names.names([
      ...items.map((a) => a.type_id),
      ...parentTypes.filter((x): x is number => x !== undefined),
    ]);
    const groups = new Map<number, Map<string, { item: string; container: string | null; quantity: number }>>();
    items.forEach((a, i) => {
      const name = typeNames.get(a.type_id)!;
      if (!name.toLowerCase().includes(q)) return;
      const loc = roots.get(a.item_id)!;
      const container = parentTypes[i] !== undefined ? typeNames.get(parentTypes[i]!)! : null;
      const g = groups.get(loc) ?? new Map();
      const key = `${a.type_id}|${container ?? ""}`;
      const row = g.get(key) ?? { item: name, container, quantity: 0 };
      row.quantity += a.quantity;
      g.set(key, row);
      groups.set(loc, g);
    });
    const ordered = [...groups]
      .map(([loc, g]) => ({ loc, rows: [...g.values()].sort((a, b) => b.quantity - a.quantity) }))
      .sort((a, b) => b.rows.reduce((s, r) => s + r.quantity, 0) - a.rows.reduce((s, r) => s + r.quantity, 0));
    const matchRows = ordered.reduce((s, g) => s + g.rows.length, 0);
    totalRows += matchRows;
    const keptGroups: { loc: number; rows: typeof ordered[number]["rows"] }[] = [];
    for (const g of ordered) {
      if (budget <= 0) break;
      const rows = g.rows.slice(0, budget);
      budget -= rows.length;
      keptGroups.push({ loc: g.loc, rows });
    }
    const keptRows = keptGroups.reduce((s, g) => s + g.rows.length, 0);
    const names = await ctx.names.locations(
      keptGroups.map((g) => g.loc),
      await structureAccess(ctx, c),
    );
    characters.push({
      character: c.name,
      matches: matchRows,
      locations: keptGroups.map((g) => ({
        location: names.get(g.loc)!,
        total_quantity: g.rows.reduce((s, r) => s + r.quantity, 0),
        items: g.rows.map((r) => ({ item: r.item, quantity: r.quantity, ...(r.container && { container: r.container }) })),
      })),
      ...(keptRows < matchRows && { truncated: true }),
    });
  }

  const shown = ASSET_ROW_LIMIT - budget;
  return {
    search: search ?? null,
    row_limit: ASSET_ROW_LIMIT,
    rows_shown: shown,
    total_rows: totalRows,
    ...(shown < totalRows && {
      truncated: true,
      note: q ? "Output truncated; use a more specific search." : "Output truncated; pass search to find specific items.",
    }),
    characters,
  };
}

// ---- industry_jobs -----------------------------------------------------------------

/** activity_id → name, from the SDE ramActivities table (not described in the ESI schema). */
export const INDUSTRY_ACTIVITIES: Record<number, string> = {
  1: "Manufacturing",
  3: "Time Efficiency Research",
  4: "Material Efficiency Research",
  5: "Copying",
  8: "Invention",
  9: "Reactions",
};

interface IndustryJob {
  job_id: number;
  activity_id: number;
  blueprint_type_id: number;
  product_type_id?: number;
  station_id: number;
  facility_id: number;
  runs: number;
  licensed_runs?: number;
  status: "active" | "cancelled" | "delivered" | "paused" | "ready" | "reverted";
  start_date: string;
  end_date: string;
  pause_date?: string;
  probability?: number;
}

export async function industryJobs(ctx: Context, character?: string) {
  const now = Date.now();
  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, SCOPE.industry);
    const { data } = await ctx.esi.request<IndustryJob[]>(`/characters/${c.id}/industry/jobs`, authOpts(ctx, c));
    const open = data.filter((j) => j.status === "active" || j.status === "paused" || j.status === "ready");
    const [types, locations] = await Promise.all([
      ctx.names.names(open.flatMap((j) => [j.blueprint_type_id, j.product_type_id ?? j.blueprint_type_id])),
      ctx.names.locations(
        open.map((j) => j.station_id),
        await structureAccess(ctx, c),
      ),
    ]);
    const jobs = open
      .map((j) => {
        // ESI often keeps status "active" after end_date until the job is delivered.
        const ready = j.status === "ready" || (j.status === "active" && Date.parse(j.end_date) <= now);
        return {
          activity: INDUSTRY_ACTIVITIES[j.activity_id] ?? `Activity ${j.activity_id}`,
          product: types.get(j.product_type_id ?? j.blueprint_type_id)!,
          blueprint: types.get(j.blueprint_type_id)!,
          runs: j.runs,
          status: j.status,
          ready,
          end_date: j.end_date,
          end_date_local: toLocal(j.end_date),
          hours_left: ready ? 0 : hoursUntil(j.end_date, now),
          location: locations.get(j.station_id)!,
          ...(j.probability !== undefined && { probability: j.probability }),
        };
      })
      .sort((a, b) => Date.parse(a.end_date) - Date.parse(b.end_date));
    return { count: jobs.length, ready_count: jobs.filter((j) => j.ready).length, jobs };
  });
  return { timezone: localTimeZone(), characters };
}
