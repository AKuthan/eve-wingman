/**
 * Offline fixture tests for market_history (window, summary maths, missing history) and
 * for PLEX, which is priced on the global PLEX market.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { marketOrders } from "../character.js";
import { SCOPES } from "../config.js";
import { marketHistory } from "../market.js";
import { JITA_44_STATION_ID, jitaPrices } from "../tools.js";
import { type FakeRequest, type FakeReply, character, fakeContext, namesReply } from "./fake.js";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const row = (offset: number, average: number, volume: number) => ({
  date: day(offset),
  average,
  highest: average + 1,
  lowest: average - 1,
  order_count: 10,
  volume,
});

const TYPES: Record<string, number> = { tritanium: 34, "old thing": 900, "never traded": 901, "no history": 902 };
const HISTORY: Record<number, unknown[]> = {
  34: [row(-40, 1, 999), row(-2, 4, 100), row(-1, 5, 300), row(-3, 2, 200)], // unsorted on purpose
  900: [row(-100, 7, 1)],
  901: [],
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/ids") {
    const names = req.body as string[];
    const hits = names.filter((n) => TYPES[n.toLowerCase()]).map((n) => ({ id: TYPES[n.toLowerCase()], name: n }));
    return { body: hits.length ? { inventory_types: hits } : {} };
  }
  if (req.path === "/markets/10000002/history") {
    const id = Number(req.query.get("type_id"));
    if (!(id in HISTORY)) return { status: 404, body: { error: "Type not found!" } };
    return { body: HISTORY[id], headers: { "cache-control": "public, max-age=3600" } };
  }
  return undefined;
}

test("market_history summarises the window and keeps output short by default", async () => {
  const { ctx, unmatched } = fakeContext(handler, []);
  const r = await marketHistory(ctx, ["Tritanium", "Nope"], 7);
  assert.deepEqual(unmatched, []);
  assert.deepEqual(r.unresolved, ["Nope"]);
  assert.equal(r.days, 7);
  const t = r.items[0];
  assert.ok("average_price" in t);
  assert.equal(t.days_with_data, 3, "row from 40 days ago is outside the window");
  assert.equal(t.first_date, day(-3));
  assert.equal(t.last_date, day(-1));
  assert.equal(t.last_average, 5);
  assert.equal(t.average_price, round((2 + 4 + 5) / 3));
  assert.equal(t.volume_weighted_average, round((2 * 200 + 4 * 100 + 5 * 300) / 600));
  assert.equal(t.lowest, 1);
  assert.equal(t.highest, 6);
  assert.equal(t.avg_daily_volume, 200);
  assert.equal(t.avg_daily_orders, 10);
  assert.equal(t.change_pct, 150);
  assert.ok(!("daily" in t));

  const daily = await marketHistory(ctx, ["Tritanium"], 7, true);
  const d = daily.items[0];
  assert.ok("daily" in d);
  assert.deepEqual(
    d.daily!.map((x) => x.date),
    [day(-3), day(-2), day(-1)],
  );
});

test("market_history clamps days to 1..365", async () => {
  const { ctx } = fakeContext(handler, []);
  assert.equal((await marketHistory(ctx, ["Tritanium"], 0)).days, 1);
  assert.equal((await marketHistory(ctx, ["Tritanium"], 5000)).days, 365);
  const all = (await marketHistory(ctx, ["Tritanium"], 5000)).items[0];
  assert.equal(all.days_with_data, 4);
});

test("market_history returns a note, not an error, for items without history", async () => {
  const { ctx } = fakeContext(handler, []);
  const r = await marketHistory(ctx, ["Old Thing", "Never Traded", "No History"], 30);
  assert.equal(r.items.length, 3);
  for (const item of r.items) {
    assert.equal(item.days_with_data, 0);
    assert.ok("note" in item && item.note, JSON.stringify(item));
  }
  const old = r.items.find((i) => i.type_id === 900)!;
  assert.ok("note" in old && old.note.includes(day(-100)));
});

const PLEX = 44992;
const STATION = 60001768; // not Jita 4-4
const plexOrder = (order_id: number, price: number, is_buy_order: boolean, location_id = STATION) => ({
  order_id,
  type_id: PLEX,
  location_id,
  price,
  is_buy_order,
  volume_remain: 10,
});

function plexHandler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/ids") return { body: { inventory_types: [{ id: PLEX, name: "PLEX" }] } };
  if (req.path === "/universe/names") return namesReply({ [PLEX]: "PLEX", [STATION]: "Some Station" }, req);
  if (req.path === "/markets/19000001/orders") {
    return { body: [plexOrder(1, 5_000_000, false), plexOrder(2, 5_100_000, false, JITA_44_STATION_ID), plexOrder(3, 4_900_000, true)] };
  }
  if (req.path === "/markets/19000001/history") return { body: [row(-1, 4_950_000, 1000)] };
  if (/^\/characters\/\d+\/orders$/.test(req.path)) {
    const own = { ...plexOrder(9, 4_800_000, true), region_id: 19000001, volume_total: 10, issued: new Date().toISOString(), duration: 90, range: "region" };
    return { body: [own] };
  }
  return undefined;
}

test("PLEX prices and history come from the global PLEX market", async () => {
  const { ctx, unmatched } = fakeContext(plexHandler, []);
  const [p] = (await jitaPrices(ctx, ["PLEX"])).prices;
  assert.equal(p.sell_min, 5_000_000, "best order anywhere, not only at Jita 4-4");
  assert.equal(p.buy_max, 4_900_000);
  assert.match(p.note!, /global PLEX market/);
  const [h] = (await marketHistory(ctx, ["PLEX"], 7)).items;
  assert.equal(h.region_id, 19000001);
  assert.equal(h.days_with_data, 1);
  assert.deepEqual(unmatched, []);
});

test("PLEX without orders or history gets a note", async () => {
  const { ctx } = fakeContext((req) => (/orders$/.test(req.path) ? { body: [] } : /history$/.test(req.path) ? { status: 404 } : plexHandler(req)), []);
  const [p] = (await jitaPrices(ctx, ["PLEX"])).prices;
  assert.equal(p.sell_min, null);
  assert.match(p.note!, /No orders on the global PLEX market/);
  const [h] = (await marketHistory(ctx, ["PLEX"], 7)).items;
  assert.ok("note" in h && /global PLEX market/.test(h.note!));
});

test("market_orders compares PLEX orders with the global market wherever they are", async () => {
  const { ctx } = fakeContext(plexHandler, [character(7001, "Plex Pilot", [...SCOPES])]);
  const [c] = (await marketOrders(ctx)).characters;
  assert.ok("orders" in c, JSON.stringify(c));
  const o = c.orders[0];
  assert.ok("outbid" in o);
  assert.equal(o.outbid, true);
  assert.equal(o.best_price, 4_900_000);
});

function round(x: number) {
  return Math.round(x * 100) / 100;
}
