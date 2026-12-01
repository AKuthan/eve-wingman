/**
 * Offline fixture tests for lp_offers: profit maths with fees and required items, the
 * 30-day price cap, skipped offers, ranking, LP per character and corporation choice.
 * Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { ACCOUNTING, BROKER_RELATIONS, lpOffers, marketFees } from "../lp.js";
import { JITA_44_STATION_ID } from "../tools.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

const ALL = [...SCOPES];
const ANA = character(6001, "Ana Alpha", ALL);
const BEN = character(6002, "Ben Bravo", ALL);
const CAT = character(6003, "Cat Charlie", []); // no scopes

const NAVY = 1000001;
const EMBLEMS = 1000002;
const SMALL = 1000003;
const BROKEN = 1000004;
const NAMES: Record<number, string> = {
  [NAVY]: "Test Navy",
  [EMBLEMS]: "Test Emblems",
  [SMALL]: "Test Small",
  [BROKEN]: "Test Broken",
  1: "Good Item",
  2: "Overpriced Item",
  3: "Rare Item",
  4: "Navy Frigate Blueprint",
  5: "Emblem",
  6: "Tag",
  7: "No Jita Item",
  8: "Needs Unpriced",
  9: "Kredit Item",
  10: "Gift",
  11: "Failing Item",
};

const offer = (id: number, type_id: number, lp_cost: number, isk_cost: number, extra: object = {}) => ({
  offer_id: id,
  type_id,
  quantity: 1,
  lp_cost,
  isk_cost,
  required_items: [] as { type_id: number; quantity: number }[],
  ...extra,
});

const OFFERS: Record<number, unknown[]> = {
  [NAVY]: [
    offer(1, 1, 1000, 100_000, { quantity: 10, required_items: [{ type_id: 6, quantity: 5 }] }),
    offer(2, 2, 1000, 0),
    offer(3, 3, 1000, 0),
    offer(4, 4, 1000, 0),
    offer(5, 5, 1000, 0),
    offer(6, 7, 1000, 0),
    offer(7, 8, 1000, 0, { required_items: [{ type_id: 5, quantity: 1 }] }),
    offer(8, 9, 1000, 0, { ak_cost: 5 }),
    offer(9, 10, 0, 0),
    offer(10, 11, 1000, 0),
  ],
  [EMBLEMS]: [offer(20, 5, 1000, 0)],
};

// type -> [sell, buy]; 7 only trades outside Jita 4-4.
const PRICES: Record<number, [number, number]> = { 1: [100_000, 80_000], 2: [9_000_000, 1000], 3: [5_000_000, 4_000_000], 6: [2_000, 1_000], 8: [1, 1] };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const hist = (average: number, volume: number) => [
  { date: day(-100), average: 1, highest: 1, lowest: 1, order_count: 1, volume: 1_000_000 }, // outside the window
  { date: day(-1), average, highest: average, lowest: average, order_count: 1, volume },
];
const HISTORY: Record<number, unknown[]> = { 1: hist(110_000, 3000), 2: hist(500_000, 300), 3: hist(5_000_000, 3) };

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names") return namesReply(NAMES, req);
  if (req.path === "/universe/ids") {
    const q = (req.body as string[])[0].toLowerCase();
    const hit = Object.entries(NAMES).find(([id, n]) => Number(id) >= NAVY && n.toLowerCase() === q);
    return { body: hit ? { corporations: [{ id: Number(hit[0]), name: hit[1] }] } : {} };
  }
  if (req.path === "/markets/10000002/types") return { body: [1, 2, 3, 4, 6, 7, 8, 11] };
  if (req.path === "/markets/10000002/orders") {
    const id = Number(req.query.get("type_id"));
    const o = (price: number, is_buy_order: boolean, location_id = JITA_44_STATION_ID) => ({
      order_id: price,
      type_id: id,
      location_id,
      price,
      is_buy_order,
      volume_remain: 1,
    });
    if (id === 11) return { status: 400 };
    if (id === 7) return { body: [o(5, false, 60000001)] };
    const p = PRICES[id];
    return p ? { body: [o(p[0], false), o(p[1], true)] } : undefined;
  }
  if (req.path === "/markets/10000002/history") {
    const h = HISTORY[Number(req.query.get("type_id"))];
    return h ? { body: h } : { status: 404 };
  }
  let m = /^\/loyalty\/stores\/(\d+)\/offers$/.exec(req.path);
  if (m) return Number(m[1]) === BROKEN ? { status: 400 } : Number(m[1]) in OFFERS ? { body: OFFERS[Number(m[1])] } : { status: 404 };
  m = /^\/characters\/(\d+)\/(.+)$/.exec(req.path);
  if (!m) return undefined;
  const ana = Number(m[1]) === ANA.id;
  if (m[2] === "loyalty/points") {
    const lp = ana
      ? { [NAVY]: 9_500, [EMBLEMS]: 90_000, [SMALL]: 50, [BROKEN]: 20_000 }
      : { [NAVY]: 1_600, [EMBLEMS]: 0 };
    return { body: Object.entries(lp).map(([id, n]) => ({ corporation_id: Number(id), loyalty_points: n })) };
  }
  if (m[2] === "skills") {
    const skill = (skill_id: number, level: number) => ({ skill_id, active_skill_level: level, trained_skill_level: level, skillpoints_in_skill: 1 });
    return { body: { total_sp: 1, skills: ana ? [] : [skill(ACCOUNTING, 5), skill(BROKER_RELATIONS, 5)] } };
  }
  return undefined;
}

test("marketFees follows Accounting and Broker Relations", () => {
  assert.deepEqual(marketFees(0, 0), { sales_tax_percent: 7.5, broker_fee_percent: 3 });
  assert.deepEqual(marketFees(5, 5), { sales_tax_percent: 3.375, broker_fee_percent: 1.5 });
});

test("lp_offers: profit, price cap, skip reasons and LP held", async () => {
  const { ctx } = fakeContext(handler, [ANA, BEN, CAT]);
  const r = await lpOffers(ctx, { corporation: "test navy" });
  assert.deepEqual(r.fees, { sales_tax_percent: 3.375, broker_fee_percent: 1.5, source: "Ben Bravo", broker_fee_applied: true });
  assert.match(r.character_errors![0].error, /missing the esi-characters\.read_loyalty\.v1 scope/);
  assert.equal(r.corporations.length, 1);
  const c = r.corporations[0];
  assert.ok("skipped" in c, JSON.stringify(c));
  assert.equal(c.corporation, "Test Navy");
  assert.equal(c.lp_held, 11_100);
  assert.deepEqual(c.lp_by_character, [
    { character: "Ana Alpha", loyalty_points: 9_500 },
    { character: "Ben Bravo", loyalty_points: 1_600 },
  ]);
  assert.deepEqual(c.skipped, {
    no_lp_cost: 1,
    needs_other_currency: 1,
    blueprint: 1,
    not_on_forge_market: 1,
    no_jita_price: 1,
    required_item_not_priced: 1,
    price_error: 1,
    low_volume: 1,
  });

  // The 9M sell order is capped at the 500k average, so it ranks below the honest offer.
  assert.deepEqual(c.offers.map((o) => o.item), ["Good Item", "Overpriced Item"]);
  const [good, over] = c.offers;
  // 10 x 100,000 x (1 - 4.875%) - 100,000 ISK - 5 tags at 2,000
  assert.equal(good.profit_per_offer, 841_250);
  assert.equal(good.isk_per_lp, 841.25);
  assert.equal(good.required_items_cost, 10_000);
  assert.deepEqual(good.required_items, [{ item: "Tag", quantity: 5 }]);
  assert.equal(good.average_price_30d, 110_000, "rows outside the window are ignored");
  assert.equal(good.avg_daily_volume, 100);
  assert.equal(good.max_offers_with_held_lp, 10, "9 + 1: LP is not pooled across characters");
  assert.equal(over.unit_price, 500_000);
  assert.equal(over.jita_sell, 9_000_000);
  assert.equal(over.isk_per_lp, 475.63);
  assert.ok(!("required_items" in over));
});

test("lp_offers: limit, volume filter and buy basis (no broker fee)", async () => {
  const { ctx } = fakeContext(handler, [ANA, BEN]);
  const rare = await lpOffers(ctx, { corporation: "Test Navy", limit: 1, minDailyVolume: 0 });
  const c = rare.corporations[0];
  assert.ok("skipped" in c);
  assert.deepEqual(c.offers.map((o) => o.item), ["Rare Item"]);

  const buy = (await lpOffers(ctx, { corporation: "Test Navy", basis: "buy" })).corporations[0];
  assert.ok("skipped" in buy);
  // 10 x 80,000 x (1 - 3.375%) - 100,000 - 10,000
  assert.equal(buy.offers[0].profit_per_offer, 663_000);
});

test("lp_offers without corporation: most LP first, small balances left out, one failure isolated", async () => {
  const { ctx } = fakeContext(handler, [ANA, BEN]);
  const r = await lpOffers(ctx);
  assert.deepEqual(r.corporations.map((c) => c.corporation), ["Test Emblems", "Test Broken", "Test Navy"]);
  const [emblems, broken, navy] = r.corporations;
  assert.ok("note" in emblems && /no market price/.test(emblems.note!));
  assert.ok("error" in broken && /ESI 400/.test(broken.error));
  assert.ok("offers" in navy && navy.offers.length === 2);
  assert.ok(r.selection_note);
});

test("lp_offers works without a login for a named corporation; unknown names and empty stores", async () => {
  const { ctx } = fakeContext(handler, []);
  const r = await lpOffers(ctx, { corporation: "Test Navy" });
  assert.equal(r.fees.sales_tax_percent, 7.5);
  const c = r.corporations[0];
  assert.ok("offers" in c && c.offers[0].max_offers_with_held_lp === 0);
  await assert.rejects(lpOffers(ctx, { corporation: "Nobody" }), /Unknown corporation "Nobody"/);
  await assert.rejects(lpOffers(ctx), /No characters logged in/);
  const small = (await lpOffers(ctx, { corporation: "Test Small" })).corporations[0];
  assert.ok("note" in small && /no LP store offers/.test(small.note!));
});
