import { bestFees } from "./lp.js";
import { marketHistory } from "./market.js";
import {
  type Context,
  JITA_44_STATION_ID,
  type MarketOrder,
  PLEX_REGION_ID,
  PLEX_TYPE_ID,
  THE_FORGE_REGION_ID,
  round,
} from "./tools.js";

/**
 * appraise: prices a pasted item list at the trade hubs.
 *
 *   POST /universe/ids                 names -> type ids (public)
 *   GET  /markets/{region_id}/orders   order books (public)
 *   GET  /universe/types/{id}          volumes (public)
 *   GET  /characters/{id}/skills       market fees (optional, esi-skills.read_skills.v1)
 */

export const HUBS = {
  jita: { name: "Jita IV - Moon 4", station: JITA_44_STATION_ID, region: THE_FORGE_REGION_ID },
  amarr: { name: "Amarr VIII (Oris)", station: 60008494, region: 10000043 },
  dodixie: { name: "Dodixie IX - Moon 20", station: 60011866, region: 10000032 },
  rens: { name: "Rens VI - Moon 8", station: 60004588, region: 10000030 },
  hek: { name: "Hek VIII - Moon 12", station: 60005686, region: 10000042 },
} as const;
export type Hub = keyof typeof HUBS;
export const HUB_NAMES = Object.keys(HUBS) as [Hub, ...Hub[]];

export const MAX_APPRAISE_LINES = 500;
/** POST /universe/ids rejects the whole batch when one name is longer. */
const MAX_NAME_LENGTH = 100;

// ---- parsing -------------------------------------------------------------------------

/** Whole number with optional thousands separators (1,000 / 1.000 / 1 000 / 1'000), or null. */
export function parseQuantity(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t) && !/^\d{1,3}([,.'’\s]\d{3})+$/.test(t)) return null;
  const n = Number(t.replace(/\D/g, ""));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export interface Candidate {
  name: string;
  quantity: number;
}

const isEmptySlot = (line: string) => /^\[empty .*\]$/i.test(line.trim());

/**
 * Possible readings of one pasted line, most likely first; which one is right depends on
 * which name exists ("Zainou ... BX-802" is a name, "Tritanium 802" is not). Understands
 * inventory copies (tab separated), "Name x10", "10 x Name", "10 Name", "Name 10" and the
 * lines of an EFT fit ("[Ship, fit name]", "Module, charge").
 */
export function candidates(line: string): Candidate[] {
  const text = line.trim();
  if (!text || isEmptySlot(text)) return [];
  const out: Candidate[] = [];
  const push = (name: string, quantity: number | null) => {
    const n = name.trim();
    if (n && n.length <= MAX_NAME_LENGTH && quantity !== null) out.push({ name: n, quantity });
  };

  const header = /^\[([^,\]]+),.*\]$/.exec(text);
  if (header) {
    push(header[1], 1);
    return out;
  }
  const cells = text.split("\t").map((c) => c.trim());
  if (cells.length > 1) {
    const quantity = parseQuantity(cells[1]);
    push(cells[0], quantity);
    push(cells[1], parseQuantity(cells[0]));
    // Unstacked items are copied with an empty quantity; a text in the second column is the group.
    if (quantity === null && !/^\d/.test(cells[1])) push(cells[0], 1);
    return out;
  }

  push(text, 1);
  const number = "\\d[\\d,.'’\\u00a0\\u202f]*";
  let m = new RegExp(`^(.+?)\\s+x\\s*(${number})$`, "i").exec(text);
  if (m) push(m[1], parseQuantity(m[2]));
  m = new RegExp(`^(${number})\\s*x?\\s+(.+)$`, "i").exec(text);
  if (m) push(m[2], parseQuantity(m[1]));
  m = new RegExp(`^(.+?)\\s+(${number})$`).exec(text);
  if (m) push(m[1], parseQuantity(m[2]));
  const comma = text.indexOf(",");
  if (comma > 0) push(text.slice(0, comma), 1);
  return out;
}

// ---- order books ---------------------------------------------------------------------

/** Orders of one type at a hub's station; for PLEX the global market, whatever the hub. */
async function hubBook(ctx: Context, typeId: number, hub: Hub): Promise<MarketOrder[]> {
  const plex = typeId === PLEX_TYPE_ID;
  const orders = await ctx.esi.getAllPages<MarketOrder>(`/markets/${plex ? PLEX_REGION_ID : HUBS[hub].region}/orders`, {
    query: { order_type: "all", type_id: typeId },
  });
  return orders.filter((o) => o.type_id === typeId && (plex || o.location_id === HUBS[hub].station));
}

/** ISK for selling `quantity` at once into the buy orders, best price first. */
export function sellInto(buys: MarketOrder[], quantity: number): { isk: number; sold: number } {
  let left = quantity;
  let isk = 0;
  for (const o of [...buys].sort((a, b) => b.price - a.price)) {
    if (left <= 0) break;
    // An order's minimum shrinks to what it still wants.
    if (Math.min(o.min_volume ?? 1, o.volume_remain) > left) continue;
    const n = Math.min(left, o.volume_remain);
    isk += n * o.price;
    left -= n;
  }
  return { isk, sold: quantity - left };
}

interface Quote {
  sell_min: number | null;
  buy_max: number | null;
  sell_total: number | null;
  instant_total: number | null;
  instant_sold: number;
}

async function quote(ctx: Context, typeId: number, quantity: number, hub: Hub): Promise<Quote> {
  const book = await hubBook(ctx, typeId, hub);
  const sells = book.filter((o) => !o.is_buy_order);
  const buys = book.filter((o) => o.is_buy_order);
  const sellMin = sells.length ? Math.min(...sells.map((o) => o.price)) : null;
  const instant = sellInto(buys, quantity);
  return {
    sell_min: sellMin,
    buy_max: buys.length ? Math.max(...buys.map((o) => o.price)) : null,
    sell_total: sellMin === null ? null : round(sellMin * quantity),
    instant_total: instant.sold ? round(instant.isk) : null,
    instant_sold: instant.sold,
  };
}

const perM3 = (isk: number | null, m3: number) => (isk === null || !m3 ? null : round(isk / m3));

/** Output fields of a quote; instant_unsold only when the buy orders do not take everything. */
const priceFields = (q: Quote, quantity: number, m3: number) => ({
  sell_min: q.sell_min,
  buy_max: q.buy_max,
  sell_total: q.sell_total,
  instant_total: q.instant_total,
  ...(q.instant_sold < quantity && { instant_unsold: quantity - q.instant_sold }),
  sell_isk_per_m3: perM3(q.sell_total, m3),
  instant_isk_per_m3: perM3(q.instant_total, m3),
});

// ---- appraise ------------------------------------------------------------------------

const COMPRESSED = "Compressed ";
/** Ore, ice and gas compress one to one; the other form is always named "Compressed <name>". */
const otherFormName = (name: string) => (name.startsWith(COMPRESSED) ? name.slice(COMPRESSED.length) : COMPRESSED + name);

/** Reads a pasted list: quantity per type id (same items summed) and the lines no item name matched. */
export async function resolveList(ctx: Context, text: string) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !isEmptySlot(l));
  if (!lines.length) throw new Error("The list is empty.");
  if (lines.length > MAX_APPRAISE_LINES) throw new Error(`Too many lines (${lines.length}); at most ${MAX_APPRAISE_LINES} per call.`);

  const readings = lines.map((line) => ({ line: line.trim(), options: candidates(line) }));
  const resolved = await ctx.names.typeIds(readings.flatMap((r) => r.options.map((o) => o.name)));
  const items = new Map<number, { name: string; quantity: number }>();
  const unresolved: string[] = [];
  for (const { line, options } of readings) {
    const hit = options.find((o) => resolved.get(o.name));
    if (!hit) {
      unresolved.push(line);
      continue;
    }
    const type = resolved.get(hit.name)!;
    const row = items.get(type.id) ?? { name: type.name, quantity: 0 };
    row.quantity += hit.quantity;
    items.set(type.id, row);
  }
  return { items, unresolved };
}

export async function appraise(ctx: Context, text: string, hubs: Hub[] = ["jita"]) {
  const { items, unresolved } = await resolveList(ctx, text);
  const chosen = [...new Set(hubs)];

  const [fees, others] = await Promise.all([
    ctx.characters().then((all) => bestFees(ctx, all)),
    ctx.names.typeIds([...items.values()].map((i) => otherFormName(i.name))),
  ]);

  const rows = await Promise.all(
    [...items].map(async ([id, { name, quantity }]) => {
      try {
        const other = others.get(otherFormName(name));
        const [info, quotes, otherInfo, otherQuote] = await Promise.all([
          ctx.names.typeInfo(id),
          Promise.all(chosen.map((h) => quote(ctx, id, quantity, h))),
          other ? ctx.names.typeInfo(other.id) : null,
          other ? quote(ctx, other.id, quantity, chosen[0]) : null,
        ]);
        const m3 = round(info.packagedVolume * quantity);
        const otherM3 = round((otherInfo?.packagedVolume ?? 0) * quantity);
        return {
          item: name,
          quantity,
          volume_m3: m3,
          prices: chosen.map((hub, i) => ({ hub, ...priceFields(quotes[i], quantity, m3) })),
          ...(other &&
            otherQuote && {
              [name.startsWith(COMPRESSED) ? "if_uncompressed" : "if_compressed"]: {
                item: other.name,
                volume_m3: otherM3,
                ...priceFields(otherQuote, quantity, otherM3),
              },
            }),
        };
      } catch (err) {
        return { item: name, quantity, error: (err as Error).message };
      }
    }),
  );

  const priced = rows.flatMap((r) => ("prices" in r ? [r] : []));
  const failed = rows.flatMap((r) => ("error" in r ? [r] : []));
  const value = (r: (typeof priced)[number]) => r.prices[0].sell_total ?? r.prices[0].instant_total ?? 0;
  priced.sort((a, b) => value(b) - value(a));

  const tax = fees.sales_tax_percent / 100;
  const broker = fees.broker_fee_percent / 100;
  const volume = round(priced.reduce((a, r) => a + r.volume_m3, 0));
  const totals = chosen.map((hub, i) => {
    const sell = round(priced.reduce((a, r) => a + (r.prices[i].sell_total ?? 0), 0));
    const instant = round(priced.reduce((a, r) => a + (r.prices[i].instant_total ?? 0), 0));
    const noSell = priced.filter((r) => r.prices[i].sell_total === null).map((r) => r.item);
    const unsold = priced.filter((r) => r.prices[i].instant_unsold).map((r) => r.item);
    return {
      hub,
      station: HUBS[hub].name,
      sell_total: sell,
      sell_after_fees: round(sell * (1 - tax - broker)),
      instant_total: instant,
      instant_after_fees: round(instant * (1 - tax)),
      sell_isk_per_m3: perM3(sell, volume),
      instant_isk_per_m3: perM3(instant, volume),
      ...(noSell.length > 0 && { no_sell_orders: noSell }),
      ...(unsold.length > 0 && { not_fully_sold_at_once: unsold }),
    };
  });

  return {
    note:
      "sell_total lists everything at the hub's lowest sell price; instant_total sells at once into the buy orders placed at the hub station, best price first, so it shrinks with quantity (instant_unsold is what they do not take). Buy orders elsewhere in the region whose range reaches the hub are not counted. Totals leave out what has no orders on that side (no_sell_orders, not_fully_sold_at_once), so compare hubs only with those lists in mind. Volumes are packaged. if_compressed / if_uncompressed price the other form at the first hub, one unit for one unit; compressing cannot be undone, so if_uncompressed is only a comparison. PLEX uses the global PLEX market at every hub.",
    fees,
    volume_m3: volume,
    totals,
    items: priced,
    ...(failed.length > 0 && { failed }),
    unresolved,
  };
}


// ---- market lookup (dashboard) ---------------------------------------------------------

export const MARKET_LOOKUP_DAYS = 30;

/**
 * The dashboard's Market panel: the list priced at every trade hub, plus the history of
 * the items in The Forge over the last 30 days.
 */
export async function marketLookup(ctx: Context, text: string) {
  const quote = await appraise(ctx, text, [...HUB_NAMES]);
  const names = quote.items.map((i) => i.item);
  const history = names.length
    ? await marketHistory(ctx, names, MARKET_LOOKUP_DAYS).catch((err) => ({ error: (err as Error)?.message ?? String(err) }))
    : null;
  return { ...quote, history };
}
