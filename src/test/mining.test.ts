/**
 * Offline fixture tests for mining_ledger: totals per ore / day / system, merging of duplicate rows,
 * Jita values and unpriced ores, the day window, the row limit, a character without the scope
 * (clear "log in again" error, no request) and an ESI failure for one character.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { MAX_MINING_DAYS, MINING_ROW_LIMIT, MINING_SCOPE, type LedgerRow, clampDays, miningLedger, summarizeLedger, windowStart } from "../mining.js";
import { JITA_44_STATION_ID } from "../tools.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [...SCOPES];
const ANN = character(5001, "Ann Able", ALL);
const BEN = character(5002, "Ben Baker", ALL.filter((s) => s !== MINING_SCOPE));
const CAL = character(5003, "Cal Charlie", ALL);
const DEE = character(5004, "Dee Delta", ALL);

const VELDSPAR = 1230;
const SCORDITE = 1228;
const MYSTERY = 99001; // no market orders
const IBASH = 30003501;
const KABO = 30003502;
const NAMES: Record<number, string> = { [VELDSPAR]: "Veldspar", [SCORDITE]: "Scordite", [MYSTERY]: "Mystery Ore", [IBASH]: "Ibash", [KABO]: "Kabo" };

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const row = (date: string, type_id: number, quantity: number, solar_system_id = IBASH): LedgerRow => ({ date, type_id, quantity, solar_system_id });

const ANN_ROWS = [
  row(day(0), VELDSPAR, 1000),
  row(day(0), VELDSPAR, 500), // same day, system and ore: merged
  row(day(0), SCORDITE, 200, KABO),
  row(day(2), VELDSPAR, 300, KABO),
  row(day(2), MYSTERY, 10),
  row(day(40), VELDSPAR, 9999), // older than any window
];
const CAL_ROWS = [row(day(1), SCORDITE, 50), row(day(10), VELDSPAR, 100)];

const order = (type_id: number, price: number, is_buy_order: boolean, location_id = JITA_44_STATION_ID) => ({
  order_id: Math.round(price * 1000) + type_id,
  type_id,
  location_id,
  price,
  is_buy_order,
  volume_remain: 1000,
});
const ORDERS: Record<number, unknown[]> = {
  [VELDSPAR]: [order(VELDSPAR, 12, false), order(VELDSPAR, 15, false), order(VELDSPAR, 10, true), order(VELDSPAR, 99, true, 60000001)],
  [SCORDITE]: [order(SCORDITE, 20, false)], // no buy order
  [MYSTERY]: [],
};

const handler = (req: FakeRequest): FakeReply | undefined => {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path === "/markets/10000002/orders") return { body: ORDERS[Number(req.query.get("type_id"))] ?? [] };
  const m = /^\/characters\/(\d+)\/mining$/.exec(req.path);
  if (!m) return undefined;
  switch (Number(m[1])) {
    case ANN.id:
      return { body: ANN_ROWS };
    case CAL.id:
      return { body: CAL_ROWS };
    case DEE.id:
      return { status: 403, body: { error: "token is not valid for scope(s)" } };
  }
  return undefined;
};

test("summarizeLedger: totals per ore, day and system; duplicate rows merge", () => {
  const s = summarizeLedger([
    row("2026-12-02", VELDSPAR, 1000),
    row("2026-12-02", VELDSPAR, 500),
    row("2026-12-02", SCORDITE, 200, KABO),
    row("2026-12-01", VELDSPAR, 300, KABO),
  ]);
  assert.equal(s.total_quantity, 2000);
  assert.equal(s.days_mined, 2);
  assert.equal(s.first_date, "2026-12-01");
  assert.equal(s.last_date, "2026-12-02");
  assert.deepEqual(s.by_ore.map((o) => [o.type_id, o.quantity]), [[VELDSPAR, 1800], [SCORDITE, 200]]);
  assert.deepEqual(s.by_day.map((d) => [d.date, d.quantity]), [["2026-12-02", 1700], ["2026-12-01", 300]]);
  assert.deepEqual(s.by_system.map((x) => [x.solar_system_id, x.quantity]), [[IBASH, 1500], [KABO, 500]]);
  assert.deepEqual(s.entries.map((e) => [e.date, e.type_id, e.solar_system_id, e.quantity]), [
    ["2026-12-02", VELDSPAR, IBASH, 1500],
    ["2026-12-02", SCORDITE, KABO, 200],
    ["2026-12-01", VELDSPAR, KABO, 300],
  ]);
  assert.equal(s.sell_value, 0);
  assert.deepEqual(s.unpriced, [], "no prices asked for: nothing is unpriced");
});

test("summarizeLedger: empty ledger", () => {
  const s = summarizeLedger([]);
  assert.deepEqual([s.total_quantity, s.days_mined, s.first_date, s.last_date], [0, 0, null, null]);
  assert.deepEqual([s.by_ore, s.by_day, s.by_system, s.entries], [[], [], [], []]);
});

test("summarizeLedger: values, and ores without a price are reported instead of silently counted as 0", () => {
  const prices = new Map([
    [VELDSPAR, { sell: 12, buy: 10 }],
    [SCORDITE, { sell: 20, buy: null }],
  ]);
  const s = summarizeLedger([row("2026-12-02", VELDSPAR, 100), row("2026-12-02", SCORDITE, 10), row("2026-12-01", MYSTERY, 5)], prices);
  assert.equal(s.sell_value, 1200 + 200);
  assert.equal(s.buy_value, 1000);
  assert.deepEqual(s.unpriced, [SCORDITE, MYSTERY]);
  assert.deepEqual(s.by_day.map((d) => [d.date, d.sell, d.buy]), [["2026-12-02", 1400, 1000], ["2026-12-01", 0, 0]]);
  assert.deepEqual(s.by_ore.find((o) => o.type_id === VELDSPAR), { type_id: VELDSPAR, quantity: 100, sell: 1200, buy: 1000 });
});

test("clampDays and windowStart", () => {
  assert.equal(clampDays(), MAX_MINING_DAYS);
  assert.equal(clampDays(0), MAX_MINING_DAYS);
  assert.equal(clampDays(-5), 1);
  assert.equal(clampDays(7), 7);
  assert.equal(clampDays(999), MAX_MINING_DAYS);
  const now = Date.parse("2026-12-29T10:00:00Z");
  assert.equal(windowStart(1, now), "2026-12-29", "1 day = today only");
  assert.equal(windowStart(7, now), "2026-12-23");
});

test("mining_ledger: names, per-character and overall totals, old rows left out", async () => {
  const { ctx, unmatched } = fakeContext(handler, [ANN, CAL]);
  const r = await miningLedger(ctx);
  assert.equal(r.days, MAX_MINING_DAYS);
  assert.equal(r.since, day(MAX_MINING_DAYS - 1));
  assert.match(r.as_of_local!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  assert.equal(Date.parse(r.as_of_local!), Date.parse(r.as_of));
  assert.equal("login_note" in r, false);

  const [ann, cal] = r.characters as any[];
  assert.equal(ann.character, ANN.name);
  assert.equal(ann.total_quantity, 2010, "the 40-day-old row is not counted");
  assert.equal(ann.days_mined, 2);
  assert.deepEqual(ann.by_ore.map((o: any) => [o.ore, o.quantity]), [["Veldspar", 1800], ["Scordite", 200], ["Mystery Ore", 10]]);
  assert.deepEqual(ann.by_system.map((x: any) => [x.system, x.quantity]), [["Ibash", 1510], ["Kabo", 500]]);
  assert.deepEqual(ann.entries[0], { date: day(0), system: "Ibash", ore: "Veldspar", quantity: 1500 });
  assert.equal(ann.rows, 4);
  assert.equal("sell_value" in ann, false, "no values unless asked");
  assert.equal(cal.total_quantity, 150);

  assert.equal(r.totals.total_quantity, 2160);
  assert.deepEqual(r.totals.by_ore.map((o: any) => [o.ore, o.quantity]), [["Veldspar", 1900], ["Scordite", 250], ["Mystery Ore", 10]]);
  assert.deepEqual(r.totals.by_day.map((d: any) => [d.date, d.quantity]), [[day(0), 1700], [day(1), 50], [day(2), 310], [day(10), 100]]);
  assert.equal(r.total_rows, 6);
  assert.equal(r.rows_shown, 6);
  assert.deepEqual(unmatched, []);
});

test("mining_ledger: days narrows the window; character picks one", async () => {
  const { ctx, calls } = fakeContext(handler, [ANN, CAL]);
  const r = await miningLedger(ctx, { days: 2, character: "cal" });
  assert.equal(r.days, 2);
  assert.deepEqual(r.characters.map((c) => c.character), [CAL.name]);
  assert.equal(r.totals.total_quantity, 50, "only yesterday's row is inside 2 days");
  assert.equal(calls.some((c) => c.path === `/characters/${ANN.id}/mining`), false);
});

test("mining_ledger: with_value prices at Jita 4-4 and names unpriced ores", async () => {
  const { ctx } = fakeContext(handler, [ANN]);
  const r = await miningLedger(ctx, { withValue: true });
  const [ann] = r.characters as any[];
  // Veldspar 1800 x 12 sell / 10 buy (the 99 buy order is not at Jita 4-4); Scordite 200 x 20 sell, no buy.
  assert.equal(ann.sell_value, 1800 * 12 + 200 * 20);
  assert.equal(ann.buy_value, 1800 * 10);
  assert.deepEqual(ann.unpriced, ["Scordite", "Mystery Ore"]);
  assert.deepEqual(ann.by_ore[0], { ore: "Veldspar", quantity: 1800, sell_price: 12, buy_price: 10, sell_value: 21600, buy_value: 18000 });
  assert.deepEqual(ann.entries[0], { date: day(0), system: "Ibash", ore: "Veldspar", quantity: 1500, sell_value: 18000, buy_value: 15000 });
  assert.equal(r.totals.sell_value, ann.sell_value);
  assert.match(r.note, /Jita 4-4/);
});

test("mining_ledger: a character without the scope gets a 'log in again' error, no request, and does not hide the others", async () => {
  const { ctx, calls } = fakeContext(handler, [ANN, BEN, DEE]);
  const r = await miningLedger(ctx);
  const [ann, ben, dee] = r.characters as any[];
  assert.equal(ann.total_quantity, 2010);
  assert.match(ben.error, /missing the esi-industry\.read_character_mining\.v1 scope/);
  assert.match(ben.error, /eve-wingman login/);
  assert.equal(calls.some((c) => c.path === `/characters/${BEN.id}/mining`), false, "no ESI call without the scope");
  assert.match(r.login_note!, /developer page/);
  assert.match(r.login_note!, /eve-wingman login/);
  assert.ok(dee.error, "an ESI failure stays with its character");
  assert.equal(r.totals.total_quantity, 2010, "failed characters are not in the totals");
});

test("mining_ledger: detail rows stop at the limit, totals do not", async () => {
  const many: LedgerRow[] = [];
  for (let i = 0; i < MINING_ROW_LIMIT + 25; i++) many.push(row(day(i % 20), VELDSPAR, 1, 31000000 + i));
  const names: Record<number, string> = { ...NAMES };
  for (const m of many) names[m.solar_system_id] = `System ${m.solar_system_id}`;
  const { ctx } = fakeContext(
    (req) => (req.path === "/universe/names" ? namesReply(names, req) : req.path === `/characters/${ANN.id}/mining` ? { body: many } : undefined),
    [ANN],
  );
  const r = await miningLedger(ctx);
  const [ann] = r.characters as any[];
  assert.equal(ann.entries.length, MINING_ROW_LIMIT);
  assert.equal(ann.truncated, true);
  assert.equal(r.truncated, true);
  assert.equal(r.total_rows, MINING_ROW_LIMIT + 25);
  assert.equal(r.totals.total_quantity, MINING_ROW_LIMIT + 25);
  assert.equal(ann.entries[0].date, day(0), "newest first");
});
