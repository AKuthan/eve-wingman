import type { Scope } from "./config.js";
import { localTimeZone, toLocal } from "./time.js";
import { SCOPE, structureAccess } from "./character.js";
import { type Context, authOpts, hoursUntil, perCharacter, requireScope, round } from "./tools.js";

/**
 * Wallet activity and jump clones (read-only):
 *
 *   GET /characters/{id}/wallet/journal       esi-wallet.read_character_wallet.v1   (X-Pages, ~30 days kept by ESI)
 *   GET /characters/{id}/wallet/transactions  esi-wallet.read_character_wallet.v1   (newest first, up to 2500 rows)
 *   GET /characters/{id}/clones               esi-clones.read_clones.v1
 *   GET /characters/{id}/implants             esi-clones.read_implants.v1
 *   GET /characters/{id}/skills               esi-skills.read_skills.v1             (Infomorph Synchronizing level)
 */

export const CLONE_SCOPE: Record<"clones" | "implants" | "skills", Scope> = {
  clones: "esi-clones.read_clones.v1",
  implants: "esi-clones.read_implants.v1",
  skills: "esi-skills.read_skills.v1",
};

/** ESI keeps about 30 days of wallet journal. */
export const MAX_ACTIVITY_DAYS = 30;
export const ITEM_ROW_LIMIT = 20;
const DAY_MS = 86_400_000;
const isoSec = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

// ---- wallet_activity ---------------------------------------------------------------

interface JournalEntry {
  id: number;
  date: string;
  ref_type: string;
  amount?: number;
  description: string;
  first_party_id?: number;
  second_party_id?: number;
}

interface Transaction {
  transaction_id: number;
  date: string;
  type_id: number;
  location_id: number;
  quantity: number;
  unit_price: number;
  is_buy: boolean;
  is_personal: boolean;
}

/** Journal ref_types summed into fees_and_taxes (all of them are ISK paid out). */
export const FEE_REF_TYPES = new Set([
  "brokers_fee",
  "transaction_tax",
  "contract_brokers_fee",
  "contract_sales_tax",
  "contract_deposit_sales_tax",
  "planetary_export_tax",
  "planetary_import_tax",
  "industry_job_tax",
  "reprocessing_tax",
]);

interface ItemAgg {
  type_id: number;
  quantity: number;
  isk: number;
}

function addItem(map: Map<number, ItemAgg>, t: Transaction) {
  const e = map.get(t.type_id) ?? { type_id: t.type_id, quantity: 0, isk: 0 };
  e.quantity += t.quantity;
  e.isk += t.quantity * t.unit_price;
  map.set(t.type_id, e);
}

const itemRows = (map: Map<number, ItemAgg>, names: Map<number, string>, limit = ITEM_ROW_LIMIT) =>
  [...map.values()]
    .sort((a, b) => b.isk - a.isk)
    .slice(0, limit)
    .map((e) => ({ item: names.get(e.type_id)!, quantity: e.quantity, isk: round(e.isk), avg_price: round(e.isk / e.quantity) }));

const sumIsk = (m: Map<number, ItemAgg>) => round([...m.values()].reduce((s, e) => s + e.isk, 0));

export async function walletActivity(ctx: Context, character?: string, days = MAX_ACTIVITY_DAYS) {
  const d = Math.min(Math.max(Math.round(days) || MAX_ACTIVITY_DAYS, 1), MAX_ACTIVITY_DAYS);
  const sinceMs = Date.now() - d * DAY_MS;
  const since = isoSec(sinceMs);
  const allSold = new Map<number, ItemAgg>();
  const own = new Set((await ctx.characters()).map((c) => c.id));

  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, SCOPE.wallet);
    const [journalAll, { data: txAll }] = await Promise.all([
      ctx.esi.getAllPages<JournalEntry>(`/characters/${c.id}/wallet/journal`, authOpts(ctx, c)),
      ctx.esi.request<Transaction[]>(`/characters/${c.id}/wallet/transactions`, authOpts(ctx, c)),
    ]);
    const journal = journalAll.filter((j) => Date.parse(j.date) >= sinceMs);
    const tx = txAll.filter((t) => Date.parse(t.date) >= sinceMs);

    let income = 0;
    let expenses = 0;
    let fees = 0;
    let transfers = 0;
    const byType = new Map<string, { amount: number; count: number }>();
    for (const j of journal) {
      const a = j.amount ?? 0;
      const internal =
        j.first_party_id !== j.second_party_id && own.has(j.first_party_id ?? 0) && own.has(j.second_party_id ?? 0);
      if (internal) transfers += a;
      else if (a > 0) income += a;
      else expenses += a;
      if (FEE_REF_TYPES.has(j.ref_type)) fees += a;
      const e = byType.get(j.ref_type) ?? { amount: 0, count: 0 };
      e.amount += a;
      e.count++;
      byType.set(j.ref_type, e);
    }

    const sold = new Map<number, ItemAgg>();
    const bought = new Map<number, ItemAgg>();
    for (const t of tx) {
      addItem(t.is_buy ? bought : sold, t);
      if (!t.is_buy) addItem(allSold, t);
    }
    const names = await ctx.names.names(tx.map((t) => t.type_id));
    const last = tx.reduce<Transaction | undefined>((a, t) => (!a || Date.parse(t.date) > Date.parse(a.date) ? t : a), undefined);

    return {
      income: round(income),
      expenses: round(expenses),
      net: round(income + expenses),
      transfers_between_own_characters: round(transfers),
      fees_and_taxes: round(fees),
      by_type: [...byType]
        .map(([ref_type, e]) => ({ ref_type, amount: round(e.amount), count: e.count }))
        .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
      sales_isk: sumIsk(sold),
      purchases_isk: sumIsk(bought),
      transactions: tx.length,
      last_transaction_date: last?.date ?? null,
      last_transaction_date_local: toLocal(last?.date),
      sold: itemRows(sold, names),
      bought: itemRows(bought, names),
      ...((sold.size > ITEM_ROW_LIMIT || bought.size > ITEM_ROW_LIMIT) && { items_truncated: true }),
    };
  });

  type Ok = Extract<(typeof characters)[number], { net: number }>;
  const ok = characters.filter((c): c is Ok => "net" in c);
  const total = (k: "income" | "expenses" | "net" | "fees_and_taxes" | "sales_isk" | "purchases_isk") =>
    round(ok.reduce((s, c) => s + c[k], 0));
  const names = await ctx.names.names([...allSold.keys()]);
  return {
    timezone: localTimeZone(),
    days: d,
    since,
    since_local: toLocal(since),
    note: `Journal amounts: positive = ISK in, negative = ISK out (by_type uses ESI ref_type names). ISK moved between logged-in characters is in transfers_between_own_characters and not in income / expenses / net. Buy orders are paid through market_escrow. ESI keeps about ${MAX_ACTIVITY_DAYS} days of journal and the newest 2500 market transactions. sold / bought / top_sold are market transactions only, sorted by ISK (top ${ITEM_ROW_LIMIT} per character, top 10 overall).`,
    totals: {
      income: total("income"),
      expenses: total("expenses"),
      net: total("net"),
      fees_and_taxes: total("fees_and_taxes"),
      sales_isk: total("sales_isk"),
      purchases_isk: total("purchases_isk"),
    },
    top_sold: itemRows(allSold, names, 10),
    characters,
  };
}

// ---- jump_clones -------------------------------------------------------------------

interface ClonesResponse {
  home_location?: { location_id?: number; location_type?: "station" | "structure" };
  jump_clones: { implants: number[]; jump_clone_id: number; location_id: number; location_type: "station" | "structure"; name?: string }[];
  last_clone_jump_date?: string;
  last_station_change_date?: string;
}

/** Base time between clone jumps; Infomorph Synchronizing cuts 1 hour per level (type description). */
export const BASE_CLONE_JUMP_HOURS = 24;
export const INFOMORPH_SYNCHRONIZING = 33399;

export async function jumpClones(ctx: Context, character?: string) {
  const now = Date.now();
  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, CLONE_SCOPE.clones);
    const hasImplants = c.scopes.includes(CLONE_SCOPE.implants);
    const hasSkills = c.scopes.includes(CLONE_SCOPE.skills);
    const [{ data }, implants, skills] = await Promise.all([
      ctx.esi.request<ClonesResponse>(`/characters/${c.id}/clones`, authOpts(ctx, c)),
      hasImplants ? ctx.esi.request<number[]>(`/characters/${c.id}/implants`, authOpts(ctx, c)).then((r) => r.data) : null,
      hasSkills
        ? ctx.esi
            .request<{ skills: { skill_id: number; active_skill_level: number }[] }>(`/characters/${c.id}/skills`, authOpts(ctx, c))
            .then((r) => r.data.skills)
        : null,
    ]);

    const level = skills?.find((s) => s.skill_id === INFOMORPH_SYNCHRONIZING)?.active_skill_level ?? 0;
    const cooldown = BASE_CLONE_JUMP_HOURS - level;
    const next = data.last_clone_jump_date ? isoSec(Date.parse(data.last_clone_jump_date) + cooldown * 3_600_000) : null;
    const available = next === null || Date.parse(next) <= now;

    const home = data.home_location?.location_id;
    const [typeNames, locations] = await Promise.all([
      ctx.names.names([...(implants ?? []), ...data.jump_clones.flatMap((j) => j.implants)]),
      ctx.names.locations([...(home ? [home] : []), ...data.jump_clones.map((j) => j.location_id)], await structureAccess(ctx, c)),
    ]);

    return {
      home_station: home ? locations.get(home)! : null,
      jump_available: available,
      next_jump_date: available ? null : next,
      next_jump_date_local: available ? null : toLocal(next!),
      hours_until_jump: available ? 0 : hoursUntil(next!, now),
      cooldown_hours: cooldown,
      ...(!hasSkills && { cooldown_note: `${CLONE_SCOPE.skills} missing; Infomorph Synchronizing assumed to be 0` }),
      last_clone_jump_date: data.last_clone_jump_date ?? null,
      last_clone_jump_date_local: toLocal(data.last_clone_jump_date),
      last_station_change_date: data.last_station_change_date ?? null,
      last_station_change_date_local: toLocal(data.last_station_change_date),
      active_implants: implants ? implants.map((id) => typeNames.get(id)!) : null,
      ...(!hasImplants && { implants_note: `${CLONE_SCOPE.implants} missing; run \`eve-wingman login\` again for this character` }),
      jump_clone_count: data.jump_clones.length,
      jump_clones: data.jump_clones
        .map((j) => ({
          ...(j.name && { name: j.name }),
          location: locations.get(j.location_id)!,
          implants: j.implants.map((id) => typeNames.get(id)!),
        }))
        .sort((a, b) => a.location.localeCompare(b.location)),
    };
  });
  return {
    timezone: localTimeZone(),
    note: `Next jump = last_clone_jump_date + (${BASE_CLONE_JUMP_HOURS} h - 1 h per Infomorph Synchronizing level). Implants of the active clone are in active_implants.`,
    characters,
  };
}
