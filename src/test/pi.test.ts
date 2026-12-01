/**
 * Offline fixture tests for pi_colonies (storage, with_value), pi_storage and pi_expiring.
 * Uses a fake ESI (no network, no keychain, no login).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { piColonies, piExpiring, piStorage } from "../pi.js";
import { toLocal } from "../time.js";
import { type FakeRequest, type FakeReply, character, fakeContext, isoIn, namesReply } from "./fake.js";

// Local-time fields below are checked against the default zone.
delete process.env.EVE_WINGMAN_TIMEZONE;

const PLANETS = "esi-planets.manage_planets.v1";
const ALICE = character(1001, "Alice Alpha", [PLANETS]);
const BOB = character(1002, "Bob Beta", [PLANETS]);
const CAROL = character(1003, "Carol Gamma", [PLANETS]);

const NAMES: Record<number, string> = {
  30000142: "Jita",
  30000144: "Perimeter",
  2268: "Aqueous Liquids",
  2073: "Microorganisms",
  2393: "Bacteria",
  3645: "Water",
  2544: "Barren Launchpad",
};

const colony = (planet_id: number, solar_system_id: number) => ({
  planet_id,
  planet_type: "temperate",
  solar_system_id,
  upgrade_level: 4,
  num_pins: 5,
  owner_id: 0,
  last_update: "2026-11-20T10:00:00Z",
});
const extractor = (pin_id: number, product: number, expiry?: string) => ({
  pin_id,
  type_id: 2848,
  latitude: 0,
  longitude: 0,
  ...(expiry && { expiry_time: expiry }),
  extractor_details: { product_type_id: product, cycle_time: 1800, qty_per_cycle: 100, heads: [{}, {}] },
});
const store = (pin_id: number, contents: [number, number][]) => ({
  pin_id,
  type_id: 2544,
  latitude: 0,
  longitude: 0,
  contents: contents.map(([type_id, amount]) => ({ type_id, amount })),
});

// Times are computed once so expected ordering is deterministic.
const T = { a1aq: isoIn(5), a1micro: isoIn(-2), a2aq: isoIn(30), b3: isoIn(1) };

const LAYOUTS: Record<string, unknown[]> = {
  "1001/40000001": [
    extractor(1, 2268, T.a1aq),
    extractor(2, 2073, T.a1micro),
    // Factory input buffer: must NOT count as storage.
    { pin_id: 3, type_id: 2473, latitude: 0, longitude: 0, factory_details: { schematic_id: 121 }, contents: [{ type_id: 2268, amount: 500 }] },
    store(4, [
      [2393, 1000],
      [2268, 300],
    ]), // launchpad
    store(5, [[2393, 500]]), // storage facility
    store(6, [[3645, 10]]), // command center
  ],
  "1001/40000002": [extractor(7, 2268, T.a2aq), store(8, [[2393, 50]])],
  "1002/40000003": [store(9, [[3645, 40]])], // no extractors at all
  "1002/40000004": [extractor(10, 2268)], // extractor without a program
  "1002/40000005": [extractor(11, 2073, T.b3)],
};

const ORDERS: Record<number, unknown[]> = {
  2393: [
    { order_id: 1, type_id: 2393, location_id: 60003760, price: 120, is_buy_order: false, volume_remain: 5 },
    { order_id: 2, type_id: 2393, location_id: 60003760, price: 100, is_buy_order: false, volume_remain: 7 },
    { order_id: 3, type_id: 2393, location_id: 60003760, price: 80, is_buy_order: true, volume_remain: 9 },
    { order_id: 4, type_id: 2393, location_id: 60008494, price: 90, is_buy_order: false, volume_remain: 1 }, // Amarr, ignored
  ],
  2268: [{ order_id: 5, type_id: 2268, location_id: 60003760, price: 10, is_buy_order: false, volume_remain: 1 }],
  3645: [],
};

const TYPES: Record<number, unknown> = {
  2544: { volume: 0, capacity: 1000 },
  2393: { volume: 0.5 },
  2268: { volume: 0.01 },
  3645: { volume: 0.5 },
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  let m = /^\/characters\/(\d+)\/planets\/?$/.exec(req.path);
  if (m) {
    if (req.auth !== `Bearer fake-token-${m[1]}`) return { status: 401 };
    if (m[1] === "1001") return { body: [colony(40000001, 30000142), colony(40000002, 30000144)] };
    if (m[1] === "1002") return { body: [colony(40000003, 30000142), colony(40000004, 30000142), colony(40000005, 30000144)] };
    if (m[1] === "1003") return { status: 403, body: { error: "token not valid for scope(s): esi-planets.manage_planets.v1" } };
  }
  m = /^\/characters\/(\d+)\/planets\/(\d+)$/.exec(req.path);
  if (m && LAYOUTS[`${m[1]}/${m[2]}`]) return { body: { links: [], routes: [], pins: LAYOUTS[`${m[1]}/${m[2]}`] } };
  m = /^\/universe\/planets\/(\d+)$/.exec(req.path);
  if (m) return { body: { name: `Planet ${m[1]}`, planet_id: Number(m[1]), system_id: 30000142, type_id: 11, position: {} } };
  m = /^\/universe\/types\/(\d+)$/.exec(req.path);
  if (m && TYPES[Number(m[1])]) return { body: TYPES[Number(m[1])] };
  if (req.path === "/universe/schematics/121") return { body: { schematic_name: "Bacteria", cycle_time: 1800 } };
  if (req.path === "/markets/10000002/orders") {
    assert.equal(req.query.get("order_type"), "all");
    return { body: ORDERS[Number(req.query.get("type_id"))] ?? [], headers: { "x-pages": "1" } };
  }
  return undefined;
}

test("pi_colonies aggregates storage pins (not factories) by type, largest first", async () => {
  const { ctx, unmatched, calls } = fakeContext(handler, [ALICE, BOB]);
  const r = await piColonies(ctx);
  assert.deepEqual(unmatched, []);
  const alice = r.characters.find((c) => c.character === ALICE.name)!;
  assert.ok("colonies" in alice);
  const a1 = alice.colonies.find((c) => c.planet === "Planet 40000001")!;
  assert.equal(a1.system, "Jita");
  assert.deepEqual(a1.storage, [
    { item: "Bacteria", amount: 1500 },
    { item: "Aqueous Liquids", amount: 300 },
    { item: "Water", amount: 10 },
  ]);
  assert.deepEqual(a1.factories, [{ product: "Bacteria", count: 1, cycle_time_s: 1800 }]);
  assert.equal(a1.extractors.length, 2);
  assert.ok(!("storage_sell_value" in a1), "no value fields without with_value");
  assert.equal(r.timezone, "Europe/Istanbul");
  assert.equal(a1.last_update_local, toLocal(a1.last_update, "Europe/Istanbul"));
  for (const e of a1.extractors) {
    assert.ok(e.expiry_time, "fixture extractors are running");
    assert.equal(e.expiry_time_local, toLocal(e.expiry_time, "Europe/Istanbul"));
    assert.match(e.expiry_time_local!, /\+03:00$/);
  }
  assert.ok(!calls.some((c) => c.path.startsWith("/markets/")), "no market requests without with_value");
});

test("pi_colonies with_value prices storage at Jita and totals per colony and character", async () => {
  const { ctx, unmatched, calls } = fakeContext(handler, [ALICE, BOB]);
  const r = await piColonies(ctx, "alice", true);
  assert.deepEqual(unmatched, []);
  assert.equal(r.characters.length, 1);
  const alice = r.characters[0];
  assert.ok("colonies" in alice);
  const [a1, a2] = ["Planet 40000001", "Planet 40000002"].map((p) => alice.colonies.find((c) => c.planet === p)!);
  assert.deepEqual(a1.storage, [
    { item: "Bacteria", amount: 1500, jita_sell: 100, jita_buy: 80, sell_value: 150000, buy_value: 120000 },
    { item: "Aqueous Liquids", amount: 300, jita_sell: 10, jita_buy: null, sell_value: 3000, buy_value: null },
    { item: "Water", amount: 10, jita_sell: null, jita_buy: null, sell_value: null, buy_value: null },
  ]);
  assert.equal(a1.storage_sell_value, 153000);
  assert.equal(a1.storage_buy_value, 120000);
  assert.equal(a2.storage_sell_value, 5000);
  assert.equal(a2.storage_buy_value, 4000);
  assert.equal(alice.storage_sell_value, 158000);
  assert.equal(alice.storage_buy_value, 124000);
  // Bacteria appears in two colonies but its order book is requested once; no name lookups for prices.
  const marketCalls = calls.filter((c) => c.path === "/markets/10000002/orders").map((c) => c.query.get("type_id"));
  assert.deepEqual(marketCalls.sort(), ["2268", "2393", "3645"]);
  assert.ok(!calls.some((c) => c.path === "/universe/ids"), "pricing works by type_id, no name round-trip");
});

test("pi_colonies isolates a character that gets 403", async () => {
  const { ctx } = fakeContext(handler, [ALICE, CAROL]);
  const r = await piColonies(ctx, undefined, true);
  const carol = r.characters.find((c) => c.character === CAROL.name)!;
  assert.ok("error" in carol && /403/.test(String(carol.error)));
  const alice = r.characters.find((c) => c.character === ALICE.name)!;
  assert.ok("colonies" in alice && alice.colonies.length === 2);
});

test("pi_storage: one row per structure, fullest first, factories excluded, errors isolated", async () => {
  const { ctx, unmatched } = fakeContext(handler, [ALICE, BOB, CAROL]);
  const r = await piStorage(ctx);
  assert.deepEqual(unmatched, []);
  assert.deepEqual(
    r.structures.map((s) => [s.character, s.planet, s.used_m3, s.capacity_m3, s.fill_percent]),
    [
      [ALICE.name, "Planet 40000001", 503, 1000, 50.3],
      [ALICE.name, "Planet 40000001", 250, 1000, 25],
      [ALICE.name, "Planet 40000002", 25, 1000, 2.5],
      [BOB.name, "Planet 40000003", 20, 1000, 2],
      [ALICE.name, "Planet 40000001", 5, 1000, 0.5],
    ],
  );
  const [top] = r.structures;
  assert.equal(top.structure, "Barren Launchpad");
  assert.deepEqual(top.contents, [
    { item: "Bacteria", amount: 1000 },
    { item: "Aqueous Liquids", amount: 300 },
  ]);
  assert.equal(top.last_update_local, toLocal(top.last_update, "Europe/Istanbul"));
  assert.deepEqual(r.errors?.map((e) => e.character), [CAROL.name]);
  assert.equal(r.min_fill_percent, 0);
  assert.equal(r.count, 5);
  assert.equal(r.timezone, "Europe/Istanbul");
});

test("pi_storage: min_fill_percent is inclusive, character narrows the list", async () => {
  const { ctx, calls } = fakeContext(handler, [ALICE, BOB]);
  const r = await piStorage(ctx, "alice", 25);
  assert.deepEqual(r.structures.map((s) => s.fill_percent), [50.3, 25]);
  assert.equal(r.count, 2);
  assert.equal(r.min_fill_percent, 25);
  assert.ok(!r.errors);
  assert.ok(!calls.some((c) => c.path.startsWith(`/characters/${BOB.id}/`)), "other characters are not requested");
  assert.deepEqual((await piStorage(ctx, "alice", 100)).structures, []);
});

test("pi_storage: a structure with unknown capacity is kept, last, with a null fill level", async () => {
  const noCapacity = (req: FakeRequest) => (req.path === "/universe/types/2544" ? { body: { volume: 0 } } : handler(req));
  const { ctx } = fakeContext(noCapacity, [BOB]);
  const r = await piStorage(ctx, undefined, 80);
  assert.deepEqual(r.structures.map((s) => [s.used_m3, s.capacity_m3, s.fill_percent]), [[20, null, null]]);
});

test("pi_expiring returns one list sorted by expiry, filtered by within_hours, with idle colonies", async () => {
  const { ctx, unmatched } = fakeContext(handler, [ALICE, BOB, CAROL]);
  const r = await piExpiring(ctx);
  assert.deepEqual(unmatched, []);
  assert.equal(r.within_hours, 24);
  assert.deepEqual(
    r.extractors.map((e) => [e.character, e.product, e.expiry_time, e.expired]),
    [
      [ALICE.name, "Microorganisms", T.a1micro, true],
      [BOB.name, "Microorganisms", T.b3, false],
      [ALICE.name, "Aqueous Liquids", T.a1aq, false],
    ],
  );
  assert.ok(r.extractors[0].hours_left < 0 && r.extractors[1].hours_left > 0);
  assert.equal(r.timezone, "Europe/Istanbul");
  for (const e of r.extractors) assert.equal(e.expiry_time_local, toLocal(e.expiry_time, "Europe/Istanbul"));
  for (const c of r.idle_colonies) assert.equal(c.last_update_local, toLocal(c.last_update, "Europe/Istanbul"));
  assert.equal(r.extractors[0].system, "Jita");
  assert.deepEqual(
    r.idle_colonies.map((c) => [c.character, c.planet, c.reason]),
    [
      [BOB.name, "Planet 40000003", "no extractors installed"],
      [BOB.name, "Planet 40000004", "extractors have no expiry_time (no program running)"],
    ],
  );
  assert.equal(r.errors?.length, 1);
  assert.equal(r.errors![0].character, CAROL.name);
  assert.match(r.errors![0].error, /403/);

  const wide = await piExpiring(ctx, 48, "alice");
  assert.deepEqual(
    wide.extractors.map((e) => e.expiry_time),
    [T.a1micro, T.a1aq, T.a2aq],
  );
  assert.ok(!wide.errors);
  const none = await piExpiring(ctx, 0, "alice");
  assert.deepEqual(
    none.extractors.map((e) => e.expiry_time),
    [T.a1micro],
    "within_hours 0 keeps only already-expired programs",
  );
});

test("pi_expiring follows EVE_WINGMAN_TIMEZONE for _local fields, UTC fields unchanged", async () => {
  const { ctx } = fakeContext(handler, [ALICE]);
  process.env.EVE_WINGMAN_TIMEZONE = "Asia/Tokyo";
  try {
    const r = await piExpiring(ctx, 48);
    assert.equal(r.timezone, "Asia/Tokyo");
    assert.ok(r.extractors.length > 0);
    for (const e of r.extractors) {
      assert.match(e.expiry_time, /Z$/);
      assert.match(e.expiry_time_local, /\+09:00$/);
      assert.equal(Date.parse(e.expiry_time_local), Date.parse(e.expiry_time), "same instant");
    }
  } finally {
    delete process.env.EVE_WINGMAN_TIMEZONE;
  }
});
