import { blueprintKind, loadBlueprints } from "./blueprints.js";
import { bestFees } from "./lp.js";
import type { RefBlueprint } from "./ref.js";
import { type Context, type JitaQuote, findCharacters, jitaQuotes, round } from "./tools.js";

/**
 * blueprint_cost: what building from the blueprints you own costs and returns.
 *
 *   ESI      /characters/{id}/blueprints   which blueprints, runs and ME
 *            /markets/{region}/orders      Jita 4-4 prices of materials and products
 *            /markets/prices               adjusted prices (job cost base), only with `system`
 *            /industry/systems             manufacturing cost index, only with `system`
 *   EVE Ref  /blueprints/{type_id}         materials, product and time per run (static data)
 *
 * Materials are bought at the lowest Jita sell price. Quantities apply the blueprint's own ME
 * per job; structure and rig bonuses are not known and not applied. The job cost is an
 * estimate: estimated item value x (system cost index + SCC surcharge), without the facility
 * tax and without structure bonuses.
 */

export const DEFAULT_COST_ROWS = 25;
export const MAX_COST_ROWS = 100;
/** Share of the estimated item value every industry job pays to the SCC. */
export const SCC_SURCHARGE = 0.04;
/** A product whose best buy order is below this share of its lowest sell price (or has no buy order) is flagged thin_market. */
export const THIN_MARKET_RATIO = 0.6;
/** Rows at or below this count list their materials without being asked. */
const AUTO_MATERIALS_ROWS = 3;

export type CostBasis = "sell" | "buy";

export interface CostOptions {
  character?: string;
  search?: string;
  system?: string;
  basis?: CostBasis;
  limit?: number;
  withMaterials?: boolean;
}

/** Units of one material a job of `runs` runs needs at material efficiency `me` (percent), before structure bonuses. */
export function materialsForJob(base: number, runs: number, me: number): number {
  return Math.max(runs, Math.ceil(round(runs * base * (1 - me / 100), 2)));
}

interface Job {
  runs: number;
  me: number;
  count: number;
}

interface Owned {
  copies: Job[];
  /** Best ME among the originals, or null without one. */
  originalMe: number | null;
  owners: Map<string, number>;
}

async function costIndex(ctx: Context, system: string) {
  const { data: ids } = await ctx.esi.request<{ systems?: { id: number; name: string }[] }>("/universe/ids", {
    method: "POST",
    body: [system.trim()],
  });
  const hit = ids.systems?.find((s) => s.name.toLowerCase() === system.trim().toLowerCase());
  if (!hit) throw new Error(`Unknown solar system "${system}". Use the exact system name, e.g. "Uadelah".`);
  const { data } = await ctx.esi.request<{ solar_system_id: number; cost_indices: { activity: string; cost_index: number }[] }[]>(
    "/industry/systems",
  );
  const index = data.find((s) => s.solar_system_id === hit.id)?.cost_indices.find((c) => c.activity === "manufacturing")?.cost_index;
  if (index === undefined) throw new Error(`ESI lists no manufacturing cost index for ${hit.name}.`);
  return { name: hit.name, index };
}

async function adjustedPrices(ctx: Context): Promise<Map<number, number>> {
  const { data } = await ctx.esi.request<{ type_id: number; adjusted_price?: number }[]>("/markets/prices");
  return new Map(data.map((p) => [p.type_id, p.adjusted_price ?? 0]));
}

export async function blueprintCost(ctx: Context, opts: CostOptions = {}) {
  const basis: CostBasis = opts.basis ?? "sell";
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_COST_ROWS) || DEFAULT_COST_ROWS, 1), MAX_COST_ROWS);
  const q = opts.search?.trim().toLowerCase() || undefined;
  const chars = await findCharacters(ctx, opts.character);
  // Fails fast on a bad system name, before any per-blueprint work.
  const system = opts.system ? await costIndex(ctx, opts.system) : null;

  const errors: { character: string; error: string }[] = [];
  const owned = new Map<number, Owned>();
  await Promise.all(
    chars.map(async (c) => {
      try {
        for (const b of await loadBlueprints(ctx, c)) {
          const o = owned.get(b.type_id) ?? { copies: [], originalMe: null, owners: new Map<string, number>() };
          if (blueprintKind(b) === "copy") {
            o.copies.push({ runs: b.runs, me: b.material_efficiency, count: 1 });
            o.owners.set(c.name, (o.owners.get(c.name) ?? 0) + b.runs);
          } else {
            o.originalMe = Math.max(o.originalMe ?? 0, b.material_efficiency);
            if (!o.owners.has(c.name)) o.owners.set(c.name, 0);
          }
          owned.set(b.type_id, o);
        }
      } catch (err) {
        errors.push({ character: c.name, error: (err as Error).message ?? String(err) });
      }
    }),
  );

  const bpNames = await ctx.names.names([...owned.keys()]);
  const wanted = [...owned].filter(([id]) => !q || bpNames.get(id)!.toLowerCase().includes(q));

  const skipped: { blueprint: string; reason: string }[] = [];
  const refs = await Promise.all(
    wanted.map(async ([id]) => {
      try {
        return await ctx.ref.blueprint(id);
      } catch (err) {
        skipped.push({ blueprint: bpNames.get(id)!, reason: (err as Error).message ?? String(err) });
        return undefined;
      }
    }),
  );

  interface Plan {
    typeId: number;
    owned: Owned;
    product: { type_id: number; quantity: number };
    base: { type_id: number; quantity: number }[];
    /** Materials for every run on hand (copies) or for one run (original only). */
    total: Map<number, number>;
    runs: number | null;
    seconds: number;
  }
  const plans: Plan[] = [];
  wanted.forEach(([id, o], i) => {
    const ref: RefBlueprint | null | undefined = refs[i];
    if (ref === undefined) return;
    const m = ref?.activities?.manufacturing;
    const product = m?.products && Object.values(m.products)[0];
    if (!m || !product) {
      skipped.push({ blueprint: bpNames.get(id)!, reason: "no manufacturing data (reaction formula, relic or unknown blueprint)" });
      return;
    }
    const base = Object.values(m.materials ?? {});
    const jobs: Job[] = o.copies.length ? o.copies : [{ runs: 1, me: o.originalMe ?? 0, count: 1 }];
    const total = new Map<number, number>();
    for (const j of jobs) {
      for (const mat of base) total.set(mat.type_id, (total.get(mat.type_id) ?? 0) + j.count * materialsForJob(mat.quantity, j.runs, j.me));
    }
    plans.push({
      typeId: id,
      owned: o,
      product,
      base,
      total,
      runs: o.copies.length ? o.copies.reduce((a, j) => a + j.runs * j.count, 0) : null,
      seconds: m.time ?? 0,
    });
  });

  const typeIds = plans.flatMap((p) => [p.product.type_id, ...p.base.map((m) => m.type_id)]);
  const [quotes, names, fees, adjusted] = await Promise.all([
    jitaQuotes(ctx, typeIds),
    ctx.names.names(typeIds),
    ctx.characters().then((all) => bestFees(ctx, all)),
    system ? adjustedPrices(ctx) : Promise.resolve(null),
  ]);
  const quote = (id: number): JitaQuote | null => {
    const v = quotes.get(id);
    return v && !(v instanceof Error) ? v : null;
  };
  const tax = fees.sales_tax_percent / 100;
  const broker = fees.broker_fee_percent / 100;

  const rows = plans.map((p) => {
    const runs = p.runs ?? 1;
    const missing: string[] = [];
    let materialCost = 0;
    const materials = [...p.total].map(([id, quantity]) => {
      const price = quote(id)?.sell_min ?? null;
      if (price === null) missing.push(names.get(id)!);
      else materialCost += quantity * price;
      return { item: names.get(id)!, quantity, unit_price: price, cost: price === null ? null : round(quantity * price) };
    });
    materials.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));

    const eiv = adjusted ? p.base.reduce((a, m) => a + m.quantity * (adjusted.get(m.type_id) ?? 0), 0) : null;
    const jobCost = eiv !== null && system ? eiv * runs * (system.index + SCC_SURCHARGE) : null;

    const pq = quote(p.product.type_id);
    const unitPrice = basis === "sell" ? (pq?.sell_min ?? null) : (pq?.buy_max ?? null);
    const units = runs * p.product.quantity;
    const revenue = unitPrice === null ? null : units * unitPrice * (1 - tax - (basis === "sell" ? broker : 0));
    const cost = materialCost + (jobCost ?? 0);
    const profit = revenue === null || missing.length ? null : revenue - cost;
    const per = (x: number | null) => (x === null ? null : round(x / runs));

    return {
      blueprint: bpNames.get(p.typeId)!,
      kind: p.runs === null ? ("original" as const) : ("copy" as const),
      product: names.get(p.product.type_id)!,
      units_per_run: p.product.quantity,
      runs: p.runs,
      owners: [...p.owned.owners].map(([character, r]) => ({ character, ...(p.runs !== null && { runs: r }) })),
      product_sell_min: pq?.sell_min ?? null,
      product_buy_max: pq?.buy_max ?? null,
      per_run: { material_cost: per(materialCost), job_cost: per(jobCost), revenue: per(revenue), profit: per(profit) },
      ...(p.runs !== null && {
        total: {
          material_cost: round(materialCost),
          job_cost: jobCost === null ? null : round(jobCost),
          revenue: revenue === null ? null : round(revenue),
          profit: profit === null ? null : round(profit),
        },
      }),
      margin_percent: profit === null || cost <= 0 ? null : round((profit / cost) * 100, 1),
      ...(pq?.sell_min != null && (pq.buy_max ?? 0) < pq.sell_min * THIN_MARKET_RATIO && { thin_market: true }),
      hours_per_run: round(p.seconds / 3600, 2),
      ...(missing.length && { missing_prices: missing }),
      materials,
    };
  });

  const rank = (r: (typeof rows)[number]) => r.total?.profit ?? r.per_run.profit;
  rows.sort((a, b) => (rank(b) ?? -Infinity) - (rank(a) ?? -Infinity) || a.blueprint.localeCompare(b.blueprint));
  const kept = rows.slice(0, limit);
  const withMaterials = opts.withMaterials ?? kept.length <= AUTO_MATERIALS_ROWS;

  return {
    basis,
    search: opts.search ?? null,
    system: system ? { name: system.name, manufacturing_cost_index: system.index, scc_surcharge: SCC_SURCHARGE } : null,
    fees,
    note:
      "Materials at the lowest Jita 4-4 sell price, with the blueprint's own ME; structure and rig bonuses are not applied. " +
      "Revenue is the product at Jita 4-4 after sales tax" +
      (basis === "sell" ? " and broker fee (listed at the lowest sell price)" : " (sold at once into the highest buy order)") +
      ". " +
      (system
        ? "job_cost is an estimate: estimated item value x (system cost index + SCC surcharge), without the facility tax or structure bonuses. "
        : "No system given, so job_cost is null and not subtracted; pass system for an estimate. ") +
      "Copies: total covers every run on hand. Originals: per run only. profit is null when a price is missing (missing_prices) or the product has no orders. " +
      `thin_market marks a product whose best buy order is under ${THIN_MARKET_RATIO * 100}% of its lowest sell price: the sell price may never be paid, so compare with basis buy. ` +
      "Prices move when you buy or sell in bulk; check market_history for the product's daily volume.",
    blueprints_owned: owned.size,
    matched: wanted.length,
    rows_shown: kept.length,
    total_rows: rows.length,
    ...(kept.length < rows.length && { truncated: true }),
    blueprints: kept.map(({ materials, ...r }) => (withMaterials ? { ...r, materials } : r)),
    ...(skipped.length && { skipped: skipped.sort((a, b) => a.blueprint.localeCompare(b.blueprint)) }),
    ...(errors.length && { errors }),
  };
}
