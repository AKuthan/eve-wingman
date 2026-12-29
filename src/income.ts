import { MAX_ACTIVITY_DAYS } from "./activity.js";
import { SCOPE } from "./character.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, authOpts, perCharacter, requireScope, round } from "./tools.js";

/**
 * Income breakdown from the wallet journal alone (read-only):
 *
 *   GET /characters/{id}/wallet/journal   esi-wallet.read_character_wallet.v1   (X-Pages, ~30 days kept by ESI)
 *
 * Journal entries are grouped by source, per day and per character, and bounty
 * payouts ("ticks", paid about every 20 minutes) are chained into sessions for an
 * ISK per hour estimate.
 */

export interface IncomeJournalEntry {
  id: number;
  date: string;
  ref_type: string;
  amount?: number;
  first_party_id?: number;
  second_party_id?: number;
  /** For bounty payouts: the solar system (context_id_type "system_id"). */
  context_id?: number;
  context_id_type?: string;
}

export const INCOME_GROUPS = ["bounties", "missions", "market", "contracts", "planetary", "industry", "insurance", "own_transfers", "other"] as const;
export type IncomeGroup = (typeof INCOME_GROUPS)[number];

const REF_TYPE_GROUP: Record<string, IncomeGroup> = {
  bounty_prizes: "bounties",
  bounty_prize: "bounties",
  ess_escrow_transfer: "bounties",
  agent_mission_reward: "missions",
  agent_mission_time_bonus_reward: "missions",
  market_transaction: "market",
  market_escrow: "market",
  brokers_fee: "market",
  transaction_tax: "market",
  market_provider_tax: "market",
  planetary_import_tax: "planetary",
  planetary_export_tax: "planetary",
  planetary_construction: "planetary",
  industry_job_tax: "industry",
  manufacturing: "industry",
  copying: "industry",
  reaction: "industry",
  reprocessing_tax: "industry",
  insurance: "insurance",
};

/** ISK moved between two different logged-in characters, whatever the ref_type. */
export const isOwnTransfer = (j: IncomeJournalEntry, own: ReadonlySet<number>) =>
  j.first_party_id !== j.second_party_id && own.has(j.first_party_id ?? 0) && own.has(j.second_party_id ?? 0);

export function incomeGroup(j: IncomeJournalEntry, own: ReadonlySet<number>): IncomeGroup {
  if (isOwnTransfer(j, own)) return "own_transfers";
  if (j.ref_type.startsWith("contract_")) return "contracts";
  if (j.ref_type.startsWith("researching_")) return "industry";
  return REF_TYPE_GROUP[j.ref_type] ?? "other";
}

// ---- grouping ----------------------------------------------------------------------

interface Sum {
  income: number;
  expenses: number;
  count: number;
}

const localDay = (iso: string) => (toLocal(iso) ?? iso).slice(0, 10);

/**
 * Income, expenses and net per group and per local day. own_transfers is listed as a
 * group but left out of income / expenses / net and out of the per-day rows.
 */
export function summarizeJournal(entries: IncomeJournalEntry[], own: ReadonlySet<number>) {
  const groups = new Map<IncomeGroup, Sum>();
  const days = new Map<string, Sum & { groups: Map<IncomeGroup, number> }>();
  const add = (s: Sum, a: number) => {
    if (a > 0) s.income += a;
    else s.expenses += a;
    s.count++;
  };
  const total: Sum = { income: 0, expenses: 0, count: 0 };

  for (const j of entries) {
    const a = j.amount ?? 0;
    const g = incomeGroup(j, own);
    let gs = groups.get(g);
    if (!gs) groups.set(g, (gs = { income: 0, expenses: 0, count: 0 }));
    add(gs, a);
    if (g === "own_transfers") continue;
    add(total, a);
    const day = localDay(j.date);
    let ds = days.get(day);
    if (!ds) days.set(day, (ds = { income: 0, expenses: 0, count: 0, groups: new Map() }));
    add(ds, a);
    ds.groups.set(g, (ds.groups.get(g) ?? 0) + a);
  }

  const transfers = groups.get("own_transfers");
  return {
    income: round(total.income),
    expenses: round(total.expenses),
    net: round(total.income + total.expenses),
    transfers_between_own_characters: round((transfers?.income ?? 0) + (transfers?.expenses ?? 0)),
    groups: INCOME_GROUPS.filter((g) => groups.has(g)).map((g) => {
      const s = groups.get(g)!;
      return { group: g, income: round(s.income), expenses: round(s.expenses), net: round(s.income + s.expenses), count: s.count };
    }),
    by_day: [...days]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, s]) => ({
        date,
        income: round(s.income),
        expenses: round(s.expenses),
        net: round(s.income + s.expenses),
        groups: Object.fromEntries(INCOME_GROUPS.filter((g) => s.groups.has(g)).map((g) => [g, round(s.groups.get(g)!)])),
      })),
  };
}

// ---- bounty sessions ---------------------------------------------------------------

/** Bounties are paid out about every 20 minutes while a character keeps killing NPCs. */
export const TICK_MINUTES = 20;
/** Ticks further apart than this start a new session (tolerates one missed payout). */
export const SESSION_GAP_MINUTES = 40;
export const SESSION_ROW_LIMIT = 20;
const MIN_MS = 60_000;
const isoSec = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

export interface BountyTick {
  date: string;
  amount: number;
  system_id?: number;
}

export interface BountySession {
  /** First payout minus one tick: a payout covers the 20 minutes before it. */
  startMs: number;
  /** Time of the last payout. */
  endMs: number;
  minutes: number;
  ticks: number;
  total: number;
  isk_per_hour: number;
  system_ids: number[];
}

/** Chains payouts of one character into sessions, oldest first. */
export function bountySessions(ticks: BountyTick[], gapMinutes = SESSION_GAP_MINUTES): BountySession[] {
  const sorted = ticks.map((t) => ({ ...t, ms: Date.parse(t.date) })).sort((a, b) => a.ms - b.ms);
  const out: BountySession[] = [];
  let cur: { first: number; last: number; ticks: number; total: number; systems: Set<number> } | undefined;
  const close = () => {
    if (!cur) return;
    const minutes = (cur.last - cur.first) / MIN_MS + TICK_MINUTES;
    out.push({
      startMs: cur.first - TICK_MINUTES * MIN_MS,
      endMs: cur.last,
      minutes: round(minutes, 1),
      ticks: cur.ticks,
      total: round(cur.total),
      isk_per_hour: round((cur.total / minutes) * 60),
      system_ids: [...cur.systems],
    });
  };
  for (const t of sorted) {
    if (!cur || t.ms - cur.last > gapMinutes * MIN_MS) {
      close();
      cur = { first: t.ms, last: t.ms, ticks: 0, total: 0, systems: new Set() };
    }
    cur.last = t.ms;
    cur.ticks++;
    cur.total += t.amount;
    if (t.system_id) cur.systems.add(t.system_id);
  }
  close();
  return out;
}

interface CharacterTicks {
  character: string;
  ticks: BountyTick[];
  sessions: BountySession[];
  ess: number;
}

const sysName = (names: Map<number, string>, id: number) => names.get(id) ?? `#${id}`;

/** Bounty figures over one or more characters; sessions are always per character. */
function bountySummary(chars: CharacterTicks[], names: Map<number, string>) {
  const ticks = chars.flatMap((c) => c.ticks.map((t) => ({ ...t, character: c.character })));
  const sessions = chars.flatMap((c) => c.sessions);
  const tickIsk = ticks.reduce((s, t) => s + t.amount, 0);
  const minutes = sessions.reduce((s, x) => s + x.minutes, 0);
  const best = ticks.reduce<(typeof ticks)[number] | undefined>((a, t) => (!a || t.amount > a.amount ? t : a), undefined);
  const systems = new Map<number, { isk: number; ticks: number }>();
  for (const t of ticks) {
    if (!t.system_id) continue;
    const e = systems.get(t.system_id) ?? { isk: 0, ticks: 0 };
    e.isk += t.amount;
    e.ticks++;
    systems.set(t.system_id, e);
  }
  return {
    ticks: ticks.length,
    tick_isk: round(tickIsk),
    ess_isk: round(chars.reduce((s, c) => s + c.ess, 0)),
    best_tick: best
      ? {
          ...(chars.length > 1 && { character: best.character }),
          date: best.date,
          date_local: toLocal(best.date),
          amount: round(best.amount),
          system: best.system_id ? sysName(names, best.system_id) : null,
        }
      : null,
    sessions: sessions.length,
    session_hours: round(minutes / 60),
    isk_per_hour: minutes ? round((tickIsk / minutes) * 60) : null,
    systems: [...systems]
      .map(([id, e]) => ({ system: sysName(names, id), isk: round(e.isk), ticks: e.ticks }))
      .sort((a, b) => b.isk - a.isk),
  };
}

const sessionRow = (s: BountySession, names: Map<number, string>) => {
  const start = isoSec(s.startMs);
  const end = isoSec(s.endMs);
  return {
    start,
    start_local: toLocal(start),
    end,
    end_local: toLocal(end),
    minutes: s.minutes,
    ticks: s.ticks,
    total: s.total,
    isk_per_hour: s.isk_per_hour,
    systems: s.system_ids.map((id) => sysName(names, id)),
  };
};

// ---- wallet_income -----------------------------------------------------------------

export async function walletIncome(ctx: Context, character?: string, days = MAX_ACTIVITY_DAYS) {
  const d = Math.min(Math.max(Math.round(days) || MAX_ACTIVITY_DAYS, 1), MAX_ACTIVITY_DAYS);
  const sinceMs = Date.now() - d * 86_400_000;
  const since = isoSec(sinceMs);
  const own = new Set((await ctx.characters()).map((c) => c.id));
  const allEntries: IncomeJournalEntry[] = [];
  const allTicks: CharacterTicks[] = [];

  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, SCOPE.wallet);
    const all = await ctx.esi.getAllPages<IncomeJournalEntry>(`/characters/${c.id}/wallet/journal`, authOpts(ctx, c));
    const journal = all.filter((j) => Date.parse(j.date) >= sinceMs);

    const ticks: BountyTick[] = journal
      .filter((j) => j.ref_type === "bounty_prizes" && (j.amount ?? 0) > 0 && !isOwnTransfer(j, own))
      .map((j) => ({ date: j.date, amount: j.amount!, ...(j.context_id_type === "system_id" && j.context_id && { system_id: j.context_id }) }));
    const ess = journal.filter((j) => j.ref_type === "ess_escrow_transfer" && !isOwnTransfer(j, own)).reduce((s, j) => s + (j.amount ?? 0), 0);
    const mine: CharacterTicks = { character: c.name, ticks, sessions: bountySessions(ticks), ess };
    const names = await ctx.names.names(ticks.flatMap((t) => (t.system_id ? [t.system_id] : [])));

    allEntries.push(...journal);
    allTicks.push(mine);
    const rows = mine.sessions.map((s) => sessionRow(s, names)).reverse();
    return {
      ...summarizeJournal(journal, own),
      bounties: {
        ...bountySummary([mine], names),
        ...(rows.length > SESSION_ROW_LIMIT && { sessions_truncated: true }),
        session_list: rows.slice(0, SESSION_ROW_LIMIT),
      },
    };
  });

  const names = await ctx.names.names(allTicks.flatMap((c) => c.ticks.flatMap((t) => (t.system_id ? [t.system_id] : []))));
  return {
    timezone: localTimeZone(),
    days: d,
    since,
    since_local: toLocal(since),
    note: `Built from the wallet journal only (ESI keeps about ${MAX_ACTIVITY_DAYS} days). Positive = ISK in, negative = ISK out. Groups: bounties (bounty payouts and ESS payouts), missions (agent rewards and time bonuses), market (sales, purchases, buy-order escrow, broker fees, sales tax), contracts, planetary (import / export taxes, command centers), industry (job fees, reprocessing tax), insurance, own_transfers (ISK moved between logged-in characters; listed but NOT counted in income / expenses / net or by_day), other. by_day uses local dates. Bounty ISK per hour is an ESTIMATE from payout times, not from time actually played: payouts arrive about every ${TICK_MINUTES} minutes, payouts at most ${SESSION_GAP_MINUTES} minutes apart form one session, and a session runs from ${TICK_MINUTES} minutes before its first payout to its last payout. Amounts are after corporation tax. session_list is newest first (up to ${SESSION_ROW_LIMIT} per character).`,
    totals: { ...summarizeJournal(allEntries, own), bounties: bountySummary(allTicks, names) },
    characters,
  };
}
