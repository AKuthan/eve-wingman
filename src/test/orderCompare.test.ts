/** Undercut detection for market_orders: pure comparison against a public order book. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { type OwnOrder, PRIVATE_STRUCTURE_NOTE, compareOrder } from "../orderCompare.js";
import { type MarketOrder, PLEX_TYPE_ID } from "../tools.js";

const TRIT = 34;
const HUB = 60008494; // NPC station
const OTHER_STATION = 60008950; // same solar system as HUB
const FAR_STATION = 60011866; // another solar system
const CITADEL = 1_035_466_617_946;
const SYS = 30002187;
const FAR_SYS = 30003491;

let nextId = 1000;
const pub = (price: number, is_buy_order: boolean, extra: Partial<MarketOrder> = {}): MarketOrder => ({
  order_id: nextId++,
  type_id: TRIT,
  location_id: HUB,
  system_id: SYS,
  price,
  is_buy_order,
  volume_remain: 100,
  range: is_buy_order ? "station" : "region",
  ...extra,
});
const mine = (price: number, is_buy: boolean, location_id = HUB): OwnOrder => ({ order_id: 1, type_id: TRIT, location_id, price, is_buy });
const ownRow = (o: OwnOrder, system_id = SYS): MarketOrder => pub(o.price, o.is_buy, { order_id: o.order_id, location_id: o.location_id, system_id });

test("sell order with the lowest price at its station is the best", () => {
  const own = mine(5, false);
  const r = compareOrder(own, [ownRow(own), pub(5.2, false), pub(6, false), pub(4, false, { location_id: OTHER_STATION }), pub(4.9, true)]);
  assert.deepEqual(r, { best_price: 5, outbid: false, orders_ahead: 0 }, "cheaper orders at another station and buy orders do not count");
});

test("undercut sell order: best competing price, difference and the orders ahead", () => {
  const own = mine(5, false);
  const r = compareOrder(own, [ownRow(own), pub(4.5, false, { volume_remain: 300 }), pub(4.8, false, { volume_remain: 50 }), pub(5, false), pub(7, false)]);
  assert.deepEqual(r, { best_price: 4.5, outbid: true, outbid_by: 0.5, outbid_by_percent: 10, orders_ahead: 2, volume_ahead: 350 });
});

test("an equal price is not an undercut", () => {
  const own = mine(5, false);
  assert.equal(compareOrder(own, [ownRow(own), pub(5, false)]).outbid, false);
  const buy = mine(5, true);
  assert.equal(compareOrder(buy, [ownRow(buy), pub(5, true)]).outbid, false);
});

test("outbid buy order", () => {
  const own = mine(4, true);
  const r = compareOrder(own, [ownRow(own), pub(4.2, true), pub(4.1, true), pub(3.9, true), pub(4.5, false)]);
  assert.deepEqual(r, { best_price: 4.2, outbid: true, outbid_by: 0.2, outbid_by_percent: 5, orders_ahead: 2, volume_ahead: 200 });
});

test("buy order range: region-wide and same-system orders compete, the rest do not", () => {
  const own = mine(4, true);
  const base = [ownRow(own)];
  const at = (location_id: number, system_id: number, range: string) => pub(9, true, { location_id, system_id, range });
  const outbid = (x: MarketOrder) => compareOrder(own, [...base, x]).outbid;
  assert.equal(outbid(at(FAR_STATION, FAR_SYS, "region")), true, "region range reaches every station");
  assert.equal(outbid(at(OTHER_STATION, SYS, "solarsystem")), true, "same system, system range");
  assert.equal(outbid(at(OTHER_STATION, SYS, "5")), true, "same system, range in jumps");
  assert.equal(outbid(at(OTHER_STATION, SYS, "station")), false, "station range at another station");
  assert.equal(outbid(at(FAR_STATION, FAR_SYS, "solarsystem")), false, "another system");
  assert.equal(outbid(at(FAR_STATION, FAR_SYS, "5")), false, "jump ranges from other systems are not counted");
});

test("NPC station: compared even when the own order is not in the book yet", () => {
  assert.deepEqual(compareOrder(mine(5, false), []), { best_price: 5, outbid: false, orders_ahead: 0 });
  assert.equal(compareOrder(mine(5, false), [pub(4, false)]).outbid, true);
});

test("private structure: comparison unavailable instead of a guess", () => {
  const own = mine(5, false, CITADEL);
  const r = compareOrder(own, [pub(4, false), pub(3, false, { location_id: OTHER_STATION })]);
  assert.deepEqual(r, { best_price: null, outbid: null, compare_unavailable: PRIVATE_STRUCTURE_NOTE });
});

test("public structure: its orders are in the book, so it is compared", () => {
  const own = mine(5, false, CITADEL);
  assert.equal(compareOrder(own, [ownRow(own)]).outbid, false, "the own order alone proves the market is public");
  const r = compareOrder(own, [pub(4.75, false, { location_id: CITADEL }), pub(1, false)]);
  assert.equal(r.outbid, true);
  assert.equal(r.best_price, 4.75, "only orders in the structure compete");
});

test("PLEX: the whole global market competes, wherever the order is", () => {
  const own: OwnOrder = { order_id: 1, type_id: PLEX_TYPE_ID, location_id: CITADEL, price: 5_000_000, is_buy: false };
  const r = compareOrder(own, [pub(4_900_000, false, { type_id: PLEX_TYPE_ID, location_id: FAR_STATION, system_id: FAR_SYS })]);
  assert.equal(r.outbid, true);
  assert.equal(r.best_price, 4_900_000);
});
