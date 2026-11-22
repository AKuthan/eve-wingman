/**
 * Offline fixture tests for market_history: window, summary maths, missing history.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { marketHistory } from "../market.js";
import { type FakeRequest, type FakeReply, fakeContext } from "./fake.js";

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

function round(x: number) {
  return Math.round(x * 100) / 100;
}
