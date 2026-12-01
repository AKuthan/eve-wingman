import type { CharacterRecord, Scope } from "./config.js";
import { EsiError } from "./esi.js";
import { historyRows, windowStart } from "./market.js";
import { loyaltyRows } from "./standings.js";
import { type Context, type JitaQuote, THE_FORGE_REGION_ID, authOpts, findCharacters, jitaQuotes, round } from "./tools.js";

/**
 * lp_offers: ISK per loyalty point of LP store offers.
 *
 *   GET /loyalty/stores/{corporation_id}/offers   public
 *   GET /markets/{region_id}/types                public: types with active orders (cheap prefilter)
 *   GET /markets/{region_id}/orders, /history     public
 *   GET /characters/{id}/loyalty/points           esi-characters.read_loyalty.v1 (LP held, optional)
 *   GET /characters/{id}/skills                   esi-skills.read_skills.v1 (market fees, optional)
 */

export const DEFAULT_LP_OFFERS = 10;
export const MAX_LP_OFFERS = 50;
/** Without a corporation: at most this many, each holding at least MIN_LP_TOTAL in total. */
const MAX_CORPORATIONS = 5;
const MIN_LP_TOTAL = 10_000;
const HISTORY_DAYS = 30;
/** Market history requests per corporation; the rest of the list stays unchecked. */
const MAX_HISTORY_CHECKS = 150;
const HISTORY_BATCH = 16;

export const ACCOUNTING = 16622;
export const BROKER_RELATIONS = 3446;
const SKILLS_SCOPE: Scope = "esi-skills.read_skills.v1";

export type LpBasis = "sell" | "buy";

export interface LpOptions {
  corporation?: string;
  character?: string;
  basis?: LpBasis;
  minDailyVolume?: number;
  limit?: number;
}

interface Offer {
  offer_id: number;
  type_id: number;
  quantity: number;
  lp_cost: number;
  isk_cost: number;
  /** Analysis kredits, a second currency; such offers cannot be valued in ISK. */
  ak_cost?: number;
  required_items: { type_id: number; quantity: number }[];
}

interface Fees {
  sales_tax_percent: number;
  broker_fee_percent: number;
  source: string;
}

/** Sales tax 7.5%, 11% less per Accounting level; NPC station broker fee 3%, 0.3 points less per Broker Relations level. */
export const marketFees = (accounting: number, brokerRelations: number) => ({
  sales_tax_percent: round(7.5 * (1 - 0.11 * accounting), 4),
  broker_fee_percent: round(3 - 0.3 * brokerRelations, 4),
});

/** Fees of the character (among those given) with the lowest fees; untrained fees if none can be read. */
export async function bestFees(ctx: Context, characters: CharacterRecord[]): Promise<Fees> {
  let best: Fees = { ...marketFees(0, 0), source: "no skills (no character's skills could be read)" };
  let found = false;
  for (const c of characters) {
    if (!c.scopes.includes(SKILLS_SCOPE)) continue;
    try {
      const { data } = await ctx.esi.request<{ skills: { skill_id: number; active_skill_level: number }[] }>(
        `/characters/${c.id}/skills`,
        authOpts(ctx, c),
      );
      const lvl = (id: number) => data.skills.find((s) => s.skill_id === id)?.active_skill_level ?? 0;
      const fees = marketFees(lvl(ACCOUNTING), lvl(BROKER_RELATIONS));
      const total = (f: Fees | typeof fees) => f.sales_tax_percent + f.broker_fee_percent;
      if (!found || total(fees) < total(best)) best = { ...fees, source: c.name };
      found = true;
    } catch {
      // Skills are optional here; another character may still answer.
    }
  }
  return best;
}

/** LP balances per corporation. Characters that fail are reported, not fatal. */
async function heldLp(ctx: Context, characters: CharacterRecord[]) {
  const byCorp = new Map<number, { character: string; loyalty_points: number }[]>();
  const errors: { character: string; error: string }[] = [];
  const rows = await Promise.all(
    characters.map(async (c) => {
      try {
        return { c, rows: await loyaltyRows(ctx, c) };
      } catch (err) {
        errors.push({ character: c.name, error: (err as Error).message });
        return { c, rows: [] };
      }
    }),
  );
  for (const { c, rows: own } of rows) {
    for (const r of own) {
      const list = byCorp.get(r.corporation_id) ?? [];
      list.push({ character: c.name, loyalty_points: r.loyalty_points });
      byCorp.set(r.corporation_id, list);
    }
  }
  return { byCorp, errors };
}

interface Valued {
  offer: Offer;
  quote: JitaQuote;
  /** Best order price, not yet limited by the 30-day average. */
  orderPrice: number;
  requiredCost: number;
}

async function corporationOffers(
  ctx: Context,
  corp: { id: number; name: string },
  held: { character: string; loyalty_points: number }[],
  fees: Fees,
  basis: LpBasis,
  minDailyVolume: number,
  limit: number,
) {
  let offers: Offer[];
  try {
    ({ data: offers } = await ctx.esi.request<Offer[]>(`/loyalty/stores/${corp.id}/offers`));
  } catch (err) {
    if (!(err instanceof EsiError && err.status === 404)) throw err;
    offers = [];
  }
  const header = {
    corporation: corp.name,
    lp_held: held.reduce((a, h) => a + h.loyalty_points, 0),
    lp_by_character: [...held].sort((a, b) => b.loyalty_points - a.loyalty_points),
    total_offers: offers.length,
  };
  if (!offers.length) return { ...header, note: "This corporation has no LP store offers.", offers: [] };

  const skipped = {
    no_lp_cost: 0,
    needs_other_currency: 0,
    blueprint: 0,
    not_on_forge_market: 0,
    no_jita_price: 0,
    required_item_not_priced: 0,
    price_error: 0,
    low_volume: 0,
    not_checked: 0,
  };

  const [marketTypes, names] = await Promise.all([
    ctx.esi.getAllPages<number>(`/markets/${THE_FORGE_REGION_ID}/types`).then((t) => new Set(t)),
    ctx.names.names(offers.flatMap((o) => [o.type_id, ...o.required_items.map((r) => r.type_id)])),
  ]);
  const candidates = offers.filter((o) => {
    if (o.lp_cost <= 0) skipped.no_lp_cost++;
    else if (o.ak_cost) skipped.needs_other_currency++;
    // LP stores hand out blueprint copies, which cannot be sold on the market.
    else if (/ Blueprint$/i.test(names.get(o.type_id)!)) skipped.blueprint++;
    else if (!marketTypes.has(o.type_id)) skipped.not_on_forge_market++;
    else if (o.required_items.some((r) => !marketTypes.has(r.type_id))) skipped.required_item_not_priced++;
    else return true;
    return false;
  });

  const quotes = await jitaQuotes(
    ctx,
    candidates.flatMap((o) => [o.type_id, ...o.required_items.map((r) => r.type_id)]),
  );
  const feeRate = (fees.sales_tax_percent + (basis === "sell" ? fees.broker_fee_percent : 0)) / 100;
  const profit = (v: Valued, unit: number) => v.offer.quantity * unit * (1 - feeRate) - v.offer.isk_cost - v.requiredCost;
  const iskPerLp = (v: Valued, unit: number) => profit(v, unit) / v.offer.lp_cost;

  const valued: Valued[] = [];
  for (const offer of candidates) {
    const quote = quotes.get(offer.type_id)!;
    const required = offer.required_items.map((r) => ({ quote: quotes.get(r.type_id)!, quantity: r.quantity }));
    if (quote instanceof Error || required.some((r) => r.quote instanceof Error)) {
      skipped.price_error++;
      continue;
    }
    const orderPrice = basis === "sell" ? quote.sell_min : quote.buy_max;
    if (orderPrice === null) {
      skipped.no_jita_price++;
      continue;
    }
    let requiredCost: number | null = 0;
    for (const r of required) {
      const p = (r.quote as JitaQuote).sell_min;
      requiredCost = p === null || requiredCost === null ? null : requiredCost + p * r.quantity;
    }
    if (requiredCost === null) {
      skipped.required_item_not_priced++;
      continue;
    }
    valued.push({ offer, quote, orderPrice, requiredCost });
  }
  valued.sort((a, b) => iskPerLp(b, b.orderPrice) - iskPerLp(a, a.orderPrice));

  // Walk down from the best order-book value. The 30-day average can only lower a value, so
  // once `limit` checked offers beat the next unchecked one, the top of the list is final.
  const from = windowStart(HISTORY_DAYS);
  const ranked: { v: Valued; unit: number; average: number; dailyVolume: number; perLp: number }[] = [];
  let next = 0;
  while (next < valued.length) {
    ranked.sort((a, b) => b.perLp - a.perLp);
    if (ranked.length >= limit && ranked[limit - 1].perLp >= iskPerLp(valued[next], valued[next].orderPrice)) break;
    if (next >= MAX_HISTORY_CHECKS) {
      skipped.not_checked = valued.length - next;
      break;
    }
    const batch = valued.slice(next, Math.min(next + HISTORY_BATCH, MAX_HISTORY_CHECKS));
    next += batch.length;
    const histories = await Promise.all(
      batch.map((v) => historyRows(ctx, v.offer.type_id).catch((err: unknown) => (err instanceof Error ? err : new Error(String(err))))),
    );
    batch.forEach((v, i) => {
      const all = histories[i];
      if (all instanceof Error) {
        skipped.price_error++;
        return;
      }
      const rows = all.filter((r) => r.date >= from);
      const volume = rows.reduce((a, r) => a + r.volume, 0);
      const dailyVolume = volume / HISTORY_DAYS;
      if (!volume || dailyVolume < minDailyVolume) {
        skipped.low_volume++;
        return;
      }
      const average = rows.reduce((a, r) => a + r.average * r.volume, 0) / volume;
      const unit = Math.min(v.orderPrice, average);
      ranked.push({ v, unit, average, dailyVolume, perLp: iskPerLp(v, unit) });
    });
  }
  ranked.sort((a, b) => b.perLp - a.perLp);

  return {
    ...header,
    skipped: Object.fromEntries(Object.entries(skipped).filter(([, n]) => n > 0)),
    ...(!ranked.length && {
      note: "No offer of this corporation could be valued on the Jita market, so its LP has no market price here.",
    }),
    offers: ranked.slice(0, limit).map(({ v, unit, average, dailyVolume, perLp }) => ({
      item: names.get(v.offer.type_id)!,
      isk_per_lp: round(perLp),
      profit_per_offer: round(profit(v, unit)),
      lp_cost: v.offer.lp_cost,
      isk_cost: v.offer.isk_cost,
      ...(v.offer.required_items.length > 0 && {
        required_items: v.offer.required_items.map((r) => ({ item: names.get(r.type_id)!, quantity: r.quantity })),
        required_items_cost: round(v.requiredCost),
      }),
      quantity: v.offer.quantity,
      unit_price: round(unit),
      jita_sell: v.quote.sell_min,
      jita_buy: v.quote.buy_max,
      average_price_30d: round(average),
      avg_daily_volume: round(dailyVolume),
      // LP cannot be pooled, so whole offers are counted per character.
      max_offers_with_held_lp: held.reduce((a, h) => a + Math.floor(h.loyalty_points / v.offer.lp_cost), 0),
    })),
  };
}

export async function lpOffers(ctx: Context, opts: LpOptions = {}) {
  const basis = opts.basis ?? "sell";
  const minDailyVolume = Math.max(opts.minDailyVolume ?? 1, 0);
  const limit = Math.min(Math.max(Math.round(opts.limit ?? DEFAULT_LP_OFFERS), 1), MAX_LP_OFFERS);

  // A named corporation works without any login; then no LP is held and fees are untrained.
  const all = await ctx.characters();
  const holders = opts.character || !opts.corporation ? await findCharacters(ctx, opts.character) : all;

  const corp = opts.corporation ? await ctx.names.corporation(opts.corporation) : undefined;
  if (corp === null) throw new Error(`Unknown corporation "${opts.corporation}" (the exact name is needed).`);

  const [{ byCorp, errors }, fees] = await Promise.all([heldLp(ctx, holders), bestFees(ctx, all)]);

  let corps: { id: number; name: string }[];
  if (corp) {
    corps = [corp];
  } else {
    const total = (id: number) => byCorp.get(id)!.reduce((a, h) => a + h.loyalty_points, 0);
    const ids = [...byCorp.keys()]
      .filter((id) => total(id) >= MIN_LP_TOTAL)
      .sort((a, b) => total(b) - total(a))
      .slice(0, MAX_CORPORATIONS);
    const names = await ctx.names.names(ids);
    corps = ids.map((id) => ({ id, name: names.get(id)! }));
  }

  // One after another: big stores need hundreds of order books each, and many items repeat.
  const corporations = [];
  for (const c of corps) {
    try {
      corporations.push(await corporationOffers(ctx, c, byCorp.get(c.id) ?? [], fees, basis, minDailyVolume, limit));
    } catch (err) {
      corporations.push({ corporation: c.name, error: (err as Error).message });
    }
  }

  return {
    basis,
    min_daily_volume: minDailyVolume,
    fees: { ...fees, broker_fee_applied: basis === "sell" },
    note:
      `isk_per_lp = (quantity x unit_price after fees - isk_cost - required items at Jita sell) / lp_cost. unit_price is the best Jita 4-4 ${basis} order, but never above the 30-day volume-weighted average in The Forge, so a single overpriced order does not inflate it. Order depth is not considered: compare avg_daily_volume with how many you would sell. Standings can lower the real broker fee.`,
    ...(!opts.corporation && {
      selection_note: `Corporations with at least ${MIN_LP_TOTAL} LP in total, at most ${MAX_CORPORATIONS}, most LP first.`,
    }),
    ...(errors.length > 0 && { character_errors: errors }),
    corporations,
  };
}
