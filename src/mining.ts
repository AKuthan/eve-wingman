import type { Scope } from "./config.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, type JitaQuote, authOpts, jitaQuotes, perCharacter, requireScope, round } from "./tools.js";

/**
 * mining_ledger: GET /characters/{id}/mining (esi-industry.read_character_mining.v1, X-Pages).
 *
 * ESI returns one row per EVE day (UTC date, no time), solar system and ore type, for about
 * the last 30 days. Values are today's Jita 4-4 prices of the ore as it was mined.
 */

export const MINING_SCOPE: Scope = "esi-industry.read_character_mining.v1";
/** ESI keeps about 30 days of ledger. */
export const MAX_MINING_DAYS = 30;
/** Detail rows per call, shared by all characters, newest first; totals always cover everything. */
export const MINING_ROW_LIMIT = 200;
const DAY_MS = 86_400_000;

export interface LedgerRow {
  /** UTC date, "YYYY-MM-DD". */
  date: string;
  quantity: number;
  solar_system_id: number;
  type_id: number;
}

/** Unit prices of one ore; null when it has no order on that side (or the lookup failed). */
export interface OrePrice {
  sell: number | null;
  buy: number | null;
}

interface Agg {
  quantity: number;
  sell: number;
  buy: number;
}

export interface LedgerSummary {
  total_quantity: number;
  days_mined: number;
  first_date: string | null;
  last_date: string | null;
  /** Largest quantity first. */
  by_ore: ({ type_id: number } & Agg)[];
  /** Newest first. */
  by_day: ({ date: string } & Agg)[];
  /** Largest quantity first. */
  by_system: ({ solar_system_id: number } & Agg)[];
  /** Duplicate date + system + ore rows merged; newest first, then largest. */
  entries: (LedgerRow & { sell: number; buy: number })[];
  sell_value: number;
  buy_value: number;
  /** Ore types with no sell or no buy price: their rows add 0 to that side's value. */
  unpriced: number[];
}

/** UTC date string of the first day inside a window of `days` days ending today. */
export const windowStart = (days: number, now = Date.now()) => new Date(now - (days - 1) * DAY_MS).toISOString().slice(0, 10);

export const clampDays = (days?: number) => Math.min(Math.max(Math.round(days ?? MAX_MINING_DAYS) || MAX_MINING_DAYS, 1), MAX_MINING_DAYS);

/**
 * Totals of ledger rows per ore, day and system. Without `prices` every value is 0 and
 * `unpriced` is empty.
 */
export function summarizeLedger(rows: readonly LedgerRow[], prices?: ReadonlyMap<number, OrePrice>): LedgerSummary {
  const merged = new Map<string, LedgerRow & { sell: number; buy: number }>();
  const ore = new Map<number, Agg>();
  const day = new Map<string, Agg>();
  const system = new Map<number, Agg>();
  const unpriced = new Set<number>();
  const total: Agg = { quantity: 0, sell: 0, buy: 0 };
  const add = <K>(map: Map<K, Agg>, key: K, q: number, sell: number, buy: number) => {
    const e = map.get(key) ?? { quantity: 0, sell: 0, buy: 0 };
    e.quantity += q;
    e.sell += sell;
    e.buy += buy;
    map.set(key, e);
  };

  for (const r of rows) {
    const p = prices?.get(r.type_id);
    if (prices && (p?.sell == null || p?.buy == null)) unpriced.add(r.type_id);
    const sell = r.quantity * (p?.sell ?? 0);
    const buy = r.quantity * (p?.buy ?? 0);
    const key = `${r.date}|${r.solar_system_id}|${r.type_id}`;
    const m = merged.get(key) ?? { date: r.date, solar_system_id: r.solar_system_id, type_id: r.type_id, quantity: 0, sell: 0, buy: 0 };
    m.quantity += r.quantity;
    m.sell += sell;
    m.buy += buy;
    merged.set(key, m);
    add(ore, r.type_id, r.quantity, sell, buy);
    add(day, r.date, r.quantity, sell, buy);
    add(system, r.solar_system_id, r.quantity, sell, buy);
    total.quantity += r.quantity;
    total.sell += sell;
    total.buy += buy;
  }

  const dates = [...day.keys()].sort();
  const byQuantity = (a: Agg, b: Agg) => b.quantity - a.quantity;
  return {
    total_quantity: total.quantity,
    days_mined: dates.length,
    first_date: dates[0] ?? null,
    last_date: dates[dates.length - 1] ?? null,
    by_ore: [...ore].map(([type_id, a]) => ({ type_id, ...a })).sort((a, b) => byQuantity(a, b) || a.type_id - b.type_id),
    by_day: [...day].map(([date, a]) => ({ date, ...a })).sort((a, b) => b.date.localeCompare(a.date)),
    by_system: [...system].map(([solar_system_id, a]) => ({ solar_system_id, ...a })).sort((a, b) => byQuantity(a, b) || a.solar_system_id - b.solar_system_id),
    entries: [...merged.values()].sort(
      (a, b) => b.date.localeCompare(a.date) || b.quantity - a.quantity || a.type_id - b.type_id || a.solar_system_id - b.solar_system_id,
    ),
    sell_value: total.sell,
    buy_value: total.buy,
    unpriced: [...unpriced].sort((a, b) => a - b),
  };
}

export interface MiningOptions {
  character?: string;
  days?: number;
  withValue?: boolean;
}

export async function miningLedger(ctx: Context, opts: MiningOptions = {}) {
  const days = clampDays(opts.days);
  const withValue = opts.withValue ?? false;
  const since = windowStart(days);

  const loaded = await perCharacter(ctx, opts.character, async (c) => {
    requireScope(c, MINING_SCOPE);
    const all = await ctx.esi.getAllPages<LedgerRow>(`/characters/${c.id}/mining`, authOpts(ctx, c));
    return { rows: all.filter((r) => r.date >= since) };
  });

  const allRows = loaded.flatMap((c) => ("rows" in c ? c.rows : []));
  const typeIds = [...new Set(allRows.map((r) => r.type_id))];
  const [names, quotes] = await Promise.all([
    ctx.names.names([...typeIds, ...allRows.map((r) => r.solar_system_id)]),
    withValue ? jitaQuotes(ctx, typeIds) : Promise.resolve(new Map<number, JitaQuote | Error>()),
  ]);
  const prices = withValue
    ? new Map<number, OrePrice>(
        typeIds.map((id) => {
          const q = quotes.get(id);
          return [id, q && !(q instanceof Error) ? { sell: q.sell_min, buy: q.buy_max } : { sell: null, buy: null }];
        }),
      )
    : undefined;

  const value = (a: { sell: number; buy: number }) => (withValue ? { sell_value: round(a.sell), buy_value: round(a.buy) } : {});
  const name = (id: number) => names.get(id)!;
  const shape = (s: LedgerSummary) => ({
    total_quantity: s.total_quantity,
    ...(withValue && { sell_value: round(s.sell_value), buy_value: round(s.buy_value) }),
    days_mined: s.days_mined,
    first_date: s.first_date,
    last_date: s.last_date,
    by_ore: s.by_ore.map((o) => ({
      ore: name(o.type_id),
      quantity: o.quantity,
      ...(withValue && { sell_price: prices!.get(o.type_id)?.sell ?? null, buy_price: prices!.get(o.type_id)?.buy ?? null }),
      ...value(o),
    })),
    by_day: s.by_day.map((d) => ({ date: d.date, quantity: d.quantity, ...value(d) })),
    by_system: s.by_system.map((x) => ({ system: name(x.solar_system_id), quantity: x.quantity, ...value(x) })),
    ...(s.unpriced.length > 0 && { unpriced: s.unpriced.map(name) }),
  });

  let budget = MINING_ROW_LIMIT;
  let totalRows = 0;
  const characters = loaded.map((c) => {
    if (!("rows" in c)) return c;
    const s = summarizeLedger(c.rows, prices);
    totalRows += s.entries.length;
    const kept = s.entries.slice(0, Math.max(budget, 0));
    budget -= kept.length;
    return {
      character: c.character,
      ...shape(s),
      rows: s.entries.length,
      entries: kept.map((e) => ({ date: e.date, system: name(e.solar_system_id), ore: name(e.type_id), quantity: e.quantity, ...value(e) })),
      ...(kept.length < s.entries.length && { truncated: true }),
    };
  });

  const shown = MINING_ROW_LIMIT - budget;
  const needsLogin = characters.some((c) => "error" in c && c.error.includes(MINING_SCOPE));
  const generatedAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  return {
    timezone: localTimeZone(),
    as_of: generatedAt,
    as_of_local: toLocal(generatedAt),
    days,
    since,
    note:
      `Mining ledger from ESI: one row per EVE day, solar system and ore. date / since / first_date / last_date are UTC dates without a time (an EVE day starts at 00:00 UTC), so they have no _local twin. ESI keeps about ${MAX_MINING_DAYS} days and can lag the game by up to an hour. quantity is units of ore.` +
      (withValue ? " sell_value / buy_value price the ore as mined (not compressed or refined) at today's Jita 4-4 lowest sell / highest buy, not at the price on the day it was mined." : " Pass with_value for Jita 4-4 values."),
    ...(needsLogin && {
      login_note: `Characters that logged in before this tool existed lack ${MINING_SCOPE}. Add that scope to the application on the EVE developer page (https://developers.eveonline.com/applications), then run \`eve-wingman login\` again for each of them. Other tools keep working meanwhile.`,
    }),
    row_limit: MINING_ROW_LIMIT,
    rows_shown: shown,
    total_rows: totalRows,
    ...(shown < totalRows && { truncated: true }),
    totals: shape(summarizeLedger(allRows, prices)),
    characters,
  };
}
