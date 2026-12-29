/**
 * Offline fixture tests for wallet_income: grouping journal entries by source, keeping
 * transfers between own characters out of income, the per-day rows, and chaining bounty
 * payouts into sessions. Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { SESSION_GAP_MINUTES, bountySessions, incomeGroup, summarizeJournal, walletIncome } from "../income.js";
import { toLocal } from "../time.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [...SCOPES];
const IDA = character(4001, "Ida India", ALL);
const JON = character(4002, "Jon Juliet", ALL);
const KAI = character(4003, "Kai Kilo", ["esi-planets.manage_planets.v1"]);
const OWN = new Set([IDA.id, JON.id, KAI.id]);

const JITA = 30000142;
const AMARR = 30002187;
const NAMES: Record<number, string> = { [JITA]: "Jita", [AMARR]: "Amarr" };

const M = 1_000_000;
/** Fixed base 50 hours ago, so gaps between entries are exact to the minute. */
const BASE = Math.floor(Date.now() / 1000) * 1000 - 50 * 3_600_000;
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
const localDay = (iso: string) => toLocal(iso)!.slice(0, 10);

let nextId = 1;
const J = (minutes: number, ref_type: string, amount: number, extra: object = {}) => ({
  id: nextId++,
  date: at(minutes),
  ref_type,
  amount,
  description: ref_type,
  ...extra,
});
const tick = (minutes: number, amount: number, system?: number) =>
  J(minutes, "bounty_prizes", amount, system ? { context_id: system, context_id_type: "system_id" } : {});

const FIVE_DAYS = 5 * 24 * 60;
const IDA_JOURNAL = [
  // Session 1: payouts at 0, 20, 40 and 80 minutes (the 40-minute gap still continues it).
  tick(0, 10 * M, JITA),
  tick(20, 30 * M, JITA),
  tick(40, 20 * M, JITA),
  tick(80, 5 * M, AMARR),
  // 41 minutes later: a new session.
  tick(121, 15 * M, JITA),
  J(0, "ess_escrow_transfer", 7 * M),
  J(0, "agent_mission_reward", 2 * M),
  J(0, "agent_mission_time_bonus_reward", 1 * M),
  J(0, "market_transaction", 10 * M),
  J(0, "market_escrow", -4 * M),
  J(0, "brokers_fee", -0.3 * M),
  J(0, "transaction_tax", -0.2 * M),
  J(0, "contract_price", 3 * M),
  J(0, "contract_brokers_fee", -0.1 * M),
  J(0, "planetary_export_tax", -0.5 * M),
  J(0, "planetary_import_tax", -0.25 * M),
  J(0, "industry_job_tax", -0.4 * M),
  J(0, "researching_time_productivity", -0.1 * M),
  J(-FIVE_DAYS, "insurance", 6 * M),
  J(0, "player_donation", 9 * M, { first_party_id: JON.id, second_party_id: IDA.id }), // from an own character
  J(0, "player_donation", 1 * M, { first_party_id: 9_000_001, second_party_id: IDA.id }), // from a stranger
  J(0, "some_future_ref_type", -0.05 * M),
  J(-40 * 24 * 60, "bounty_prizes", 9e9), // older than the window
];
const JON_JOURNAL = [
  J(0, "player_donation", -9 * M, { first_party_id: JON.id, second_party_id: IDA.id }),
  tick(0, 12 * M),
  J(0, "market_transaction", 2 * M),
];

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  const m = /^\/characters\/(\d+)\/wallet\/journal$/.exec(req.path);
  if (!m) return undefined;
  return { body: Number(m[1]) === IDA.id ? IDA_JOURNAL : JON_JOURNAL };
}

test("incomeGroup: ref_types map to source groups, own-character transfers win", () => {
  const g = (ref_type: string, extra: object = {}) => incomeGroup({ id: 1, date: at(0), ref_type, ...extra }, OWN);
  assert.equal(g("bounty_prizes"), "bounties");
  assert.equal(g("ess_escrow_transfer"), "bounties");
  assert.equal(g("agent_mission_time_bonus_reward"), "missions");
  assert.equal(g("market_escrow"), "market");
  assert.equal(g("contract_reward"), "contracts");
  assert.equal(g("planetary_construction"), "planetary");
  assert.equal(g("researching_material_productivity"), "industry");
  assert.equal(g("reprocessing_tax"), "industry");
  assert.equal(g("insurance"), "insurance");
  assert.equal(g("player_donation"), "other");
  assert.equal(g("player_donation", { first_party_id: IDA.id, second_party_id: JON.id }), "own_transfers");
  assert.equal(g("contract_price", { first_party_id: JON.id, second_party_id: IDA.id }), "own_transfers", "any ref_type between own characters");
  assert.equal(g("player_donation", { first_party_id: IDA.id, second_party_id: IDA.id }), "other", "same id on both sides is not a transfer");
  assert.equal(g("player_donation", { first_party_id: IDA.id, second_party_id: 9_000_001 }), "other");
});

test("bountySessions: gap limit, duration, ISK per hour", () => {
  const t = (minutes: number, amount: number, system_id?: number) => ({ date: at(minutes), amount, ...(system_id && { system_id }) });
  assert.deepEqual(bountySessions([]), []);

  // Unsorted input; a single payout counts as one 20-minute tick.
  const s = bountySessions([t(121, 15 * M, JITA), t(20, 30 * M, JITA), t(0, 10 * M, JITA), t(80, 5 * M, AMARR), t(40, 20 * M, JITA)]);
  assert.equal(SESSION_GAP_MINUTES, 40);
  assert.deepEqual(s, [
    { startMs: BASE - 20 * 60_000, endMs: BASE + 80 * 60_000, minutes: 100, ticks: 4, total: 65 * M, isk_per_hour: 39 * M, system_ids: [JITA, AMARR] },
    { startMs: BASE + 101 * 60_000, endMs: BASE + 121 * 60_000, minutes: 20, ticks: 1, total: 15 * M, isk_per_hour: 45 * M, system_ids: [JITA] },
  ]);
  // A tighter gap splits the first session at the 40-minute hole.
  assert.deepEqual(bountySessions([t(0, 1), t(20, 1), t(40, 1), t(80, 1)], 30).map((x) => x.ticks), [3, 1]);
});

test("summarizeJournal: own transfers are listed but not counted", () => {
  const r = summarizeJournal(JON_JOURNAL, OWN);
  assert.equal(r.income, 14 * M);
  assert.equal(r.expenses, 0);
  assert.equal(r.net, 14 * M);
  assert.equal(r.transfers_between_own_characters, -9 * M);
  assert.deepEqual(r.groups, [
    { group: "bounties", income: 12 * M, expenses: 0, net: 12 * M, count: 1 },
    { group: "market", income: 2 * M, expenses: 0, net: 2 * M, count: 1 },
    { group: "own_transfers", income: 0, expenses: -9 * M, net: -9 * M, count: 1 },
  ]);
  assert.deepEqual(r.by_day, [{ date: localDay(at(0)), income: 14 * M, expenses: 0, net: 14 * M, groups: { bounties: 12 * M, market: 2 * M } }]);
});

test("wallet_income: groups, days, bounty sessions, per character and combined", async () => {
  const { ctx, unmatched } = fakeContext(handler, [IDA, JON, KAI]);
  const r = await walletIncome(ctx);
  assert.deepEqual(unmatched, []);
  assert.equal(r.days, 30);
  assert.equal(r.since_local, toLocal(r.since));
  assert.match(r.note, /ESTIMATE/);

  const [ida, jon, kai] = r.characters as any[];
  assert.equal(ida.income, 110 * M);
  assert.equal(ida.expenses, -5.9 * M);
  assert.equal(ida.net, 104.1 * M);
  assert.equal(ida.transfers_between_own_characters, 9 * M);
  assert.deepEqual(ida.groups, [
    { group: "bounties", income: 87 * M, expenses: 0, net: 87 * M, count: 6 },
    { group: "missions", income: 3 * M, expenses: 0, net: 3 * M, count: 2 },
    { group: "market", income: 10 * M, expenses: -4.5 * M, net: 5.5 * M, count: 4 },
    { group: "contracts", income: 3 * M, expenses: -0.1 * M, net: 2.9 * M, count: 2 },
    { group: "planetary", income: 0, expenses: -0.75 * M, net: -0.75 * M, count: 2 },
    { group: "industry", income: 0, expenses: -0.5 * M, net: -0.5 * M, count: 2 },
    { group: "insurance", income: 6 * M, expenses: 0, net: 6 * M, count: 1 },
    { group: "own_transfers", income: 9 * M, expenses: 0, net: 9 * M, count: 1 },
    { group: "other", income: 1 * M, expenses: -0.05 * M, net: 0.95 * M, count: 2 },
  ]);

  // Days: oldest first, local dates; the insurance payout sits alone five days earlier.
  assert.deepEqual(ida.by_day[0], { date: localDay(at(-FIVE_DAYS)), income: 6 * M, expenses: 0, net: 6 * M, groups: { insurance: 6 * M } });
  assert.equal(ida.by_day.reduce((s: number, d: any) => s + d.net, 0), ida.net);
  assert.ok(ida.by_day.every((d: any) => !("own_transfers" in d.groups)));

  const b = ida.bounties;
  assert.equal(b.ticks, 5);
  assert.equal(b.tick_isk, 80 * M);
  assert.equal(b.ess_isk, 7 * M);
  assert.deepEqual(b.best_tick, { date: at(20), date_local: toLocal(at(20)), amount: 30 * M, system: "Jita" });
  assert.equal(b.sessions, 2);
  assert.equal(b.session_hours, 2);
  assert.equal(b.isk_per_hour, 40 * M);
  assert.deepEqual(b.systems, [
    { system: "Jita", isk: 75 * M, ticks: 4 },
    { system: "Amarr", isk: 5 * M, ticks: 1 },
  ]);
  // Newest session first.
  assert.deepEqual(b.session_list, [
    { start: at(101), start_local: toLocal(at(101)), end: at(121), end_local: toLocal(at(121)), minutes: 20, ticks: 1, total: 15 * M, isk_per_hour: 45 * M, systems: ["Jita"] },
    { start: at(-20), start_local: toLocal(at(-20)), end: at(80), end_local: toLocal(at(80)), minutes: 100, ticks: 4, total: 65 * M, isk_per_hour: 39 * M, systems: ["Jita", "Amarr"] },
  ]);

  assert.equal(jon.income, 14 * M);
  assert.equal(jon.transfers_between_own_characters, -9 * M);
  assert.equal(jon.bounties.best_tick.system, null, "no system on the journal entry");
  assert.deepEqual(jon.bounties.systems, []);
  assert.equal(jon.bounties.isk_per_hour, 36 * M);
  assert.match(kai.error, /missing the esi-wallet\.read_character_wallet\.v1 scope/);

  // Combined: the transfer cancels out and is in neither income nor expenses.
  assert.equal(r.totals.income, 124 * M);
  assert.equal(r.totals.expenses, -5.9 * M);
  assert.equal(r.totals.net, 118.1 * M);
  assert.equal(r.totals.transfers_between_own_characters, 0);
  assert.deepEqual(r.totals.groups.find((g) => g.group === "own_transfers"), { group: "own_transfers", income: 9 * M, expenses: -9 * M, net: 0, count: 2 });
  assert.equal(r.totals.bounties.ticks, 6);
  assert.equal(r.totals.bounties.tick_isk, 92 * M);
  assert.equal(r.totals.bounties.sessions, 3);
  assert.equal(r.totals.bounties.session_hours, 2.33);
  assert.equal(r.totals.bounties.isk_per_hour, 39_428_571.43);
  assert.equal((r.totals.bounties.best_tick as any).character, IDA.name);
  assert.equal(r.totals.by_day.reduce((s, d) => s + d.net, 0), r.totals.net);
});

test("wallet_income: days narrows the window and is clamped", async () => {
  const { ctx } = fakeContext(handler, [IDA, JON]);
  const three = await walletIncome(ctx, "ida", 3);
  const ida = three.characters[0] as any;
  assert.equal(three.days, 3);
  assert.equal(ida.income, 104 * M, "insurance from a week ago left out");
  assert.ok(!ida.groups.some((g: any) => g.group === "insurance"));
  assert.equal(ida.transfers_between_own_characters, 9 * M, "Jon is still an own character when only Ida is asked for");

  const one = await walletIncome(ctx, "ida", 1);
  assert.equal((one.characters[0] as any).income, 0);
  assert.deepEqual(one.totals.groups, []);
  assert.equal(one.totals.bounties.isk_per_hour, null);
  assert.equal(one.totals.bounties.best_tick, null);
  assert.equal((await walletIncome(ctx, "ida", 999)).days, 30);
});
