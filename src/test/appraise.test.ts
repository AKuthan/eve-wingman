/**
 * Offline fixture tests for appraise: line parsing, quantities, selling into buy orders,
 * hubs, compression, volumes, fees, PLEX and isolated failures. Fake ESI, no login.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { HUBS, HUB_NAMES, type Hub, MAX_APPRAISE_LINES, appraise, candidates, marketLookup, parseQuantity, sellInto } from "../appraise.js";
import { SCOPES } from "../config.js";
import { ACCOUNTING, BROKER_RELATIONS } from "../lp.js";
import { type FakeReply, type FakeRequest, character, fakeContext } from "./fake.js";

const TYPES: Record<string, number> = {
  Tritanium: 34,
  Veldspar: 1230,
  "Compressed Veldspar": 62516,
  Rifter: 587,
  "Zainou 'Beancounter' Industry BX-802": 27171,
  "Warrior II": 2488,
  "200mm AutoCannon II": 2889,
  "EMP S": 185,
  PLEX: 44992,
  "Broken Thing": 999,
  "Unsold Thing": 998,
};
const VOLUMES: Record<number, object> = {
  34: { volume: 0.01, packaged_volume: 0.01 },
  1230: { volume: 0.1, packaged_volume: 0.1 },
  62516: { volume: 0.001, packaged_volume: 0.001 },
  587: { volume: 27289, packaged_volume: 2500 },
  44992: { volume: 0.01, packaged_volume: 0.01 },
};

const order = (type_id: number, price: number, is_buy_order: boolean, volume_remain: number, location_id: number = HUBS.jita.station, min_volume = 1) => ({
  order_id: Math.random(),
  type_id,
  location_id,
  price,
  is_buy_order,
  volume_remain,
  min_volume,
});

const BOOKS: Record<string, unknown[]> = {
  "10000002/34": [
    order(34, 5, false, 1000),
    order(34, 4, true, 600),
    order(34, 4.5, true, 100),
    order(34, 9, true, 5000, HUBS.jita.station, 5000), // wants 5000 at once
    order(34, 1, false, 1, 60000001), // elsewhere in the region
  ],
  "10000043/34": [order(34, 6, false, 10, HUBS.amarr.station), order(34, 3, true, 1_000_000, HUBS.amarr.station)],
  "10000002/1230": [order(1230, 10, false, 10), order(1230, 8, true, 10_000)],
  "10000002/62516": [order(62516, 12, false, 10), order(62516, 11, true, 10_000)],
  "10000002/587": [order(587, 500_000, false, 1)],
  "10000002/998": [],
  "19000001/44992": [order(44992, 5_000_000, false, 10, 60001768), order(44992, 4_900_000, true, 10, 60001768)],
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/ids") {
    const names = req.body as string[];
    assert.equal(new Set(names).size, names.length, "names must be unique");
    assert.ok(names.every((n) => n.length >= 1 && n.length <= 100));
    const byLower = new Map(Object.entries(TYPES).map(([n, id]) => [n.toLowerCase(), { id, name: n }]));
    const hits = names.map((n) => byLower.get(n.toLowerCase())).filter(Boolean);
    return { body: hits.length ? { inventory_types: hits } : {} };
  }
  let m = /^\/markets\/(\d+)\/orders$/.exec(req.path);
  if (m) {
    const id = req.query.get("type_id");
    return id === "999" ? { status: 400 } : { body: BOOKS[`${m[1]}/${id}`] ?? [] };
  }
  if (req.path === "/markets/10000002/history") {
    if (req.query.get("type_id") === "587") return { status: 500 };
    const date = new Date().toISOString().slice(0, 10);
    return { body: req.query.get("type_id") === "34" ? [{ date, average: 5, highest: 6, lowest: 4, order_count: 10, volume: 1000 }] : [] };
  }
  m = /^\/universe\/types\/(\d+)$/.exec(req.path);
  if (m) return { body: VOLUMES[Number(m[1])] ?? { volume: 1 } };
  if (/\/skills$/.test(req.path)) {
    const skill = (skill_id: number) => ({ skill_id, active_skill_level: 5, trained_skill_level: 5, skillpoints_in_skill: 1 });
    return { body: { total_sp: 1, skills: [skill(ACCOUNTING), skill(BROKER_RELATIONS)] } };
  }
  return undefined;
}

const run = (text: string, hubs?: Hub[]) => appraise(fakeContext(handler, []).ctx, text, hubs);

test("parseQuantity accepts thousands separators and rejects the rest", () => {
  for (const [text, n] of [["10", 10], ["1,000", 1000], ["1.000.000", 1_000_000], ["1 000", 1000], ["1 000", 1000], ["1'000", 1000]] as const) {
    assert.equal(parseQuantity(text), n, text);
  }
  for (const text of ["", "0", "1.5", "1,00", "abc", "12 m3", "-3"]) assert.equal(parseQuantity(text), null, text);
});

test("candidates read the usual paste formats", () => {
  const has = (line: string, name: string, quantity: number) =>
    assert.ok(candidates(line).some((c) => c.name === name && c.quantity === quantity), `${line}: ${JSON.stringify(candidates(line))}`);
  has("Tritanium\t1,234\tMineral\t\t\t12.34 m3", "Tritanium", 1234);
  has("Rifter\t\tFrigate\tShip", "Rifter", 1);
  has("Rifter\tFrigate", "Rifter", 1);
  has("10\tTritanium", "Tritanium", 10);
  has("Tritanium x10", "Tritanium", 10);
  has("Tritanium x 1.000", "Tritanium", 1000);
  has("10x Tritanium", "Tritanium", 10);
  has("10 x Tritanium", "Tritanium", 10);
  has("10 Tritanium", "Tritanium", 10);
  has("Tritanium 10", "Tritanium", 10);
  has("[Rifter, My fit]", "Rifter", 1);
  has("200mm AutoCannon II, EMP S", "200mm AutoCannon II", 1);
  assert.deepEqual(candidates("[Empty High slot]"), []);
  assert.deepEqual(candidates("Tritanium\t1.5"), [], "an unreadable quantity is not silently 1");
  assert.deepEqual(candidates("x".repeat(150)), [], "names ESI would reject are never sent");
});

test("sellInto walks the book, respects minimum volumes and stops when the orders are used up", () => {
  const b = (price: number, volume_remain: number, min_volume = 1) => order(1, price, true, volume_remain, 1, min_volume);
  assert.deepEqual(sellInto([b(1, 100), b(3, 10), b(2, 20)], 25), { isk: 30 + 30, sold: 25 });
  assert.deepEqual(sellInto([b(5, 100, 50), b(1, 100)], 25), { isk: 25, sold: 25 });
  assert.deepEqual(sellInto([b(5, 10, 50)], 25), { isk: 50, sold: 10 });
  assert.deepEqual(sellInto([], 5), { isk: 0, sold: 0 });
});

test("appraise: merged lines, ambiguous names, order book depth and unresolved lines", async () => {
  const r = await run("Tritanium x 500\n  tritanium\t300\r\n\nZainou 'Beancounter' Industry BX-802\nWarrior II x5\nNo Such Item 7\n[Empty Med slot]");
  assert.deepEqual(r.unresolved, ["No Such Item 7"]);
  const by = (n: string) => r.items.find((i) => i.item === n)!;
  assert.equal(by("Zainou 'Beancounter' Industry BX-802").quantity, 1, "the number belongs to the name");
  assert.equal(by("Warrior II").quantity, 5);
  const t = by("Tritanium");
  assert.equal(t.quantity, 800);
  assert.equal(t.volume_m3, 8);
  assert.deepEqual(t.prices, [
    {
      hub: "jita",
      sell_min: 5,
      buy_max: 9,
      sell_total: 4000,
      instant_total: 100 * 4.5 + 600 * 4,
      instant_unsold: 100,
      sell_isk_per_m3: 500,
      instant_isk_per_m3: 356.25,
    },
  ]);
  assert.deepEqual(r.totals[0].not_fully_sold_at_once, ["Tritanium", "Zainou 'Beancounter' Industry BX-802", "Warrior II"]);
  assert.equal(r.fees.sales_tax_percent, 7.5);
});

test("appraise: several hubs, packaged volume, totals after fees", async () => {
  const { ctx } = fakeContext(handler, [character(9001, "Hub Hopper", [...SCOPES])]);
  const r = await appraise(ctx, "Tritanium 100\nRifter", ["jita", "amarr", "jita"]);
  assert.deepEqual(r.totals.map((t) => t.hub), ["jita", "amarr"]);
  assert.equal(r.volume_m3, 2501, "a packaged Rifter is 2500 m3");
  const [jita, amarr] = r.totals;
  assert.equal(jita.sell_total, 500_500);
  assert.equal(jita.sell_after_fees, 476_100.63, "3.375% tax and 1.5% broker fee");
  assert.equal(jita.instant_total, 450);
  assert.equal(jita.instant_after_fees, 434.81, "no broker fee when selling at once");
  assert.equal(amarr.sell_total, 600);
  assert.deepEqual(amarr.no_sell_orders, ["Rifter"]);
});

test("appraise: compressed and uncompressed forms", async () => {
  type Form = { item: string; volume_m3: number; sell_total: number; instant_total: number; sell_isk_per_m3: number };
  const raw = (await run("Veldspar 1000")).items[0] as unknown as { volume_m3: number; if_compressed: Form };
  assert.equal(raw.volume_m3, 100);
  assert.equal(raw.if_compressed.item, "Compressed Veldspar");
  assert.equal(raw.if_compressed.volume_m3, 1);
  assert.equal(raw.if_compressed.sell_total, 12_000);
  assert.equal(raw.if_compressed.instant_total, 11_000);
  assert.equal(raw.if_compressed.sell_isk_per_m3, 12_000);
  const packed = (await run("Compressed Veldspar 10")).items[0] as unknown as { if_uncompressed: Form };
  assert.equal(packed.if_uncompressed.item, "Veldspar");
  const trit = (await run("Tritanium")).items[0];
  assert.ok(!("if_compressed" in trit) && !("if_uncompressed" in trit));
});

test("appraise: PLEX, no orders, one failing item, bad input", async () => {
  const r = await run("PLEX 2\nUnsold Thing\nBroken Thing", ["amarr"]);
  const plex = r.items.find((i) => i.item === "PLEX")!;
  assert.equal(plex.prices[0].sell_total, 10_000_000);
  assert.equal(plex.prices[0].instant_total, 9_800_000);
  const none = r.items.find((i) => i.item === "Unsold Thing")!;
  assert.equal(none.prices[0].sell_total, null);
  assert.equal(none.prices[0].instant_total, null);
  assert.equal(r.failed!.length, 1);
  assert.equal(r.failed![0].item, "Broken Thing");
  await assert.rejects(run(" \n[Empty Low slot]"), /empty/);
  await assert.rejects(run("Tritanium\n".repeat(MAX_APPRAISE_LINES + 1)), /Too many lines/);
});

test("marketLookup: every hub, with the 30-day history of the priced items", async () => {
  const fake = fakeContext(handler, []);
  const r = await marketLookup(fake.ctx, "Tritanium x10\nNo Such Item");
  assert.deepEqual(r.totals.map((t) => t.hub), HUB_NAMES);
  assert.deepEqual(r.items[0].prices.map((p) => p.sell_min), [5, 6, null, null, null]);
  assert.deepEqual(r.unresolved, ["No Such Item"]);
  const history = r.history as { days: number; items: { name: string; average_price: number; avg_daily_volume: number }[] };
  assert.equal(history.days, 30);
  assert.deepEqual(history.items.map((i) => [i.name, i.average_price, i.avg_daily_volume]), [["Tritanium", 5, 1000]]);

  const none = await marketLookup(fake.ctx, "No Such Item");
  assert.deepEqual(none.items, []);
  assert.equal(none.history, null, "nothing priced: no history request");

  const broken = await marketLookup(fake.ctx, "Rifter");
  assert.equal(broken.items[0].prices[0].sell_min, 500_000, "prices survive a failing history");
  assert.equal(typeof (broken.history as { error: string }).error, "string");
});
