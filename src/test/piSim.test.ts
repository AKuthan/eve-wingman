/**
 * Offline tests for the colony simulation (piSim) and pi_forecast: extraction formula,
 * factories, routing, overflow, snapshot time, and the tool's output on a fake ESI.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCHEMATICS } from "../piSchematics.js";
import { type SimInput, type SimPin, type SimRoute, extractorOutput, simulateColony, snapshotTime } from "../piSim.js";
import { piForecast } from "../pi.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 20);
const iso = (ms: number) => new Date(ms).toISOString();

const WATER_P0 = 2268; // Aqueous Liquids
const WATER = 3645; // schematic 121: 3000 Aqueous Liquids -> 20 Water, 30 min
const BACTERIA = 2393;
const PAD = 2544;
const STORE = 2541;
const VOLUME: Record<number, number> = { [WATER_P0]: 0.005, [WATER]: 0.19, [BACTERIA]: 0.19 };
const CAPACITY: Record<number, number> = { [PAD]: 10_000, [STORE]: 12_000 };

const storage = (pin_id: number, contents: [number, number][] = [], type_id = PAD): SimPin => ({
  pin_id,
  type_id,
  contents: contents.map(([t, amount]) => ({ type_id: t, amount })),
});
const factory = (pin_id: number, schematic_id = 121, over: Partial<SimPin> = {}): SimPin => ({ pin_id, type_id: 2473, schematic_id, ...over });
const extractor = (pin_id: number, hours: number, qty = 6000, over: Partial<SimPin> = {}): SimPin => ({
  pin_id,
  type_id: 2848,
  install_time: iso(T0),
  expiry_time: iso(T0 + hours * H),
  last_cycle_start: iso(T0),
  extractor_details: { product_type_id: WATER_P0, cycle_time: 900, qty_per_cycle: qty },
  ...over,
});
const route = (source_pin_id: number, destination_pin_id: number, content_type_id: number, quantity = 1_000_000): SimRoute => ({
  source_pin_id,
  destination_pin_id,
  content_type_id,
  quantity,
});
const run = (pins: SimPin[], routes: SimRoute[], over: Partial<SimInput> = {}) =>
  simulateColony({
    pins,
    routes,
    start: T0,
    now: T0,
    until: T0 + 48 * H,
    volume: (t) => VOLUME[t] ?? 0,
    capacity: (t) => CAPACITY[t] ?? 0,
    ...over,
  });
const near = (a: number, b: number, what?: string) => assert.ok(Math.abs(a - b) < 1e-3, `${what ?? ""} ${a} vs ${b}`);

test("schematics table: 68 entries, spot checks per tier", () => {
  assert.equal(SCHEMATICS.size, 68);
  assert.deepEqual(SCHEMATICS.get(121), { cycleSeconds: 1800, output: { typeId: WATER, quantity: 20 }, inputs: [{ typeId: WATER_P0, quantity: 3000 }] });
  for (const s of SCHEMATICS.values()) {
    assert.ok(s.inputs.length >= 1 && s.inputs.length <= 3);
    assert.equal(s.cycleSeconds, s.inputs[0].quantity === 3000 ? 1800 : 3600);
  }
});

test("extractorOutput: between the decayed base and 1.8 times it, decaying, scaled by cycle length", () => {
  for (let c = 0; c < 96; c++) {
    const base = 4272 / (1 + (c + 0.5) * 0.012);
    const n = extractorOutput(4272, 900, c);
    assert.ok(n >= Math.floor(base) && n <= base * 1.8, `cycle ${c}: ${n}`);
  }
  const sum = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => extractorOutput(4272, 900, from + i)).reduce((a, b) => a + b, 0);
  assert.ok(sum(0, 48) > sum(48, 96), "later half of the day yields less");
  // Reference value worked out by hand from the formula: base 1000, 15 min, first cycle.
  const phase = 1000 ** 0.7;
  const wave = (Math.cos(phase + 0.5 / 12) + Math.cos(phase / 2 + 0.1) + Math.cos(0.25)) / 3;
  assert.equal(extractorOutput(1000, 900, 0), Math.floor((1000 / 1.006) * (1 + 0.8 * Math.max(wave, 0))));
  assert.ok(extractorOutput(1000, 3600, 0) > extractorOutput(1000, 900, 0) * 2, "an hour-long cycle delivers about four times as much");
});

test("extractor fills storage only while its program runs and only after the snapshot", () => {
  const total = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => extractorOutput(6000, 900, from + i)).reduce((a, b) => a + b, 0);
  const r = run([extractor(1, 10), storage(2)], [route(1, 2, WATER_P0)], { now: T0 + 5 * H });
  near(r.storages[0].usedNow, total(0, 20) * 0.005, "after 5 h: 20 cycles");
  near(r.storages[0].usedEnd, total(0, 40) * 0.005, "ends after 10 h: 40 cycles");
  assert.equal(r.stoppedNow, false);

  // Same program seen 2 h in: the first 8 cycles are already in the snapshot.
  const late = run([extractor(1, 10), storage(2)], [route(1, 2, WATER_P0)], { start: T0 + 2 * H, now: T0 + 2 * H });
  near(late.storages[0].usedEnd, total(8, 40) * 0.005);

  const over = run([extractor(1, 10), storage(2)], [route(1, 2, WATER_P0)], { start: T0 + 11 * H, now: T0 + 11 * H });
  assert.equal(over.storages[0].usedEnd, 0);
  assert.equal(over.stoppedNow, true);
});

test("factories consume at cycle start, deliver at the end, and stop when inputs run out", () => {
  // 10,000 units = 3 cycles of 3000 plus 1000 that stay in the factory's buffer.
  const r = run([factory(1), storage(2, [[WATER_P0, 10_000]])], [route(2, 1, WATER_P0), route(1, 2, WATER)], { now: T0 + 0.75 * H });
  assert.deepEqual([...r.storages[0].contentsNow], [[WATER_P0, 1000], [WATER, 20]], "one done, one running, one buffered");
  near(r.storages[0].usedEnd, 60 * 0.19);
  assert.equal(r.productionEnds, T0 + 1.5 * H);
  assert.equal(r.lostByEnd.size, 0);
});

test("a cycle already running in the snapshot finishes on time", () => {
  const r = run([factory(1, 121, { last_cycle_start: iso(T0 - 0.25 * H) }), storage(2)], [route(1, 2, WATER)]);
  assert.equal(r.productionEnds, T0 + 0.25 * H);
  near(r.storages[0].usedEnd, 20 * 0.19);
  const idle = run([factory(1, 121, { last_cycle_start: iso(T0 - 5 * H) }), storage(2)], [route(1, 2, WATER)]);
  assert.equal(idle.stoppedNow, true);
  assert.equal(idle.productionEnds, T0 - 4.5 * H, "last cycle ended before the snapshot");
});

test("chained factories: P1 routed straight into a P2 factory", () => {
  const p2 = [...SCHEMATICS].find(([, s]) => s.inputs.length === 2 && s.inputs.some((i) => i.typeId === WATER) && s.inputs.some((i) => i.typeId === BACTERIA))!;
  const [id, s] = p2;
  const r = run(
    [factory(1), factory(2, id), storage(3, [[WATER_P0, 6000], [BACTERIA, 40]])],
    [route(3, 1, WATER_P0), route(1, 2, WATER), route(3, 2, BACTERIA), route(2, 3, s.output.typeId)],
  );
  // Two P1 cycles (40 Water) reach the P2 factory after 1 h; it runs one hour.
  assert.equal(r.productionEnds, T0 + 2 * H);
  assert.equal(r.lostByEnd.size, 0);
});

test("overflow: full time, partial delivery, lost amounts; two storages share and spill over", () => {
  // 1 m3 free = 200 units; the first cycle brings thousands.
  const pad = storage(2, [[WATER, 9_999 / 0.19]]);
  const first = extractorOutput(6000, 900, 0);
  const r = run([extractor(1, 0.25), pad], [route(1, 2, WATER_P0)]);
  assert.equal(r.storages[0].fullAt, T0 + 0.25 * H);
  assert.equal(r.lostByEnd.get(WATER_P0), first - 200);
  assert.equal(r.lostByNow.size, 0);

  const two = run([extractor(1, 0.25), pad, storage(3, [], STORE)], [route(1, 2, WATER_P0), route(1, 3, WATER_P0)]);
  assert.equal(two.lostByEnd.size, 0, "the rest goes to the other storage");
  assert.equal(two.storages[0].fullAt, null);
  near(two.storages[1].usedEnd, (first - 200) * 0.005);
});

test("routes cap the amount; unknown capacity never fills; unknown schematics are reported", () => {
  const first = extractorOutput(6000, 900, 0);
  const capped = run([extractor(1, 0.25), storage(2)], [route(1, 2, WATER_P0, 1000)]);
  near(capped.storages[0].usedEnd, 5);
  assert.equal(capped.lostByEnd.get(WATER_P0), first - 1000);
  assert.equal(capped.storages[0].fullAt, null, "not full, only a small route");

  const unknown = run([extractor(1, 24), storage(2, [], 999), factory(3, 99999)], [route(1, 2, WATER_P0)]);
  assert.equal(unknown.storages[0].fullAt, null);
  assert.equal(unknown.storages[0].capacity, 0);
  assert.deepEqual(unknown.unknownSchematics, [99999]);
});

test("snapshotTime: last_update, or a later cycle start, never the future", () => {
  const now = T0 + 10 * H;
  assert.equal(snapshotTime(iso(T0), [], now), T0);
  assert.equal(snapshotTime(iso(T0), [factory(1, 121, { last_cycle_start: iso(T0 + H) })], now), T0 + H);
  assert.equal(snapshotTime(iso(T0), [factory(1, 121, { last_cycle_start: iso(now + H) })], now), T0);
});

// ---- pi_forecast ---------------------------------------------------------------------

const PLANETS = "esi-planets.manage_planets.v1";
const FAY = character(8001, "Fay Foxtrot", [PLANETS]);
const GUS = character(8002, "Gus Golf", [PLANETS]); // 403
const NAMES: Record<number, string> = { 30000142: "Jita", [WATER_P0]: "Aqueous Liquids", [WATER]: "Water", [PAD]: "Barren Launchpad" };
const LAYOUTS: Record<string, { pins: SimPin[]; routes: SimRoute[] }> = {
  "40000001": { pins: [storage(1, [[WATER_P0, 6000]]), factory(2)], routes: [route(1, 2, WATER_P0), route(2, 1, WATER)] },
  "40000002": { pins: [extractor(1, 24, 2000), storage(2, [[WATER, 52_000]]), storage(3)], routes: [route(1, 2, WATER_P0)] },
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names") return namesReply(NAMES, req);
  if (req.path === "/characters/8002/planets") return { status: 403, body: { error: "token is revoked" } };
  if (req.path === "/characters/8001/planets")
    return {
      body: Object.keys(LAYOUTS).map((id) => ({ planet_id: Number(id), planet_type: "barren", solar_system_id: 30000142, upgrade_level: 5, num_pins: 2, last_update: iso(T0) })),
    };
  let m = /^\/characters\/8001\/planets\/(\d+)$/.exec(req.path);
  if (m) return { body: { links: [], ...LAYOUTS[m[1]] } };
  m = /^\/universe\/planets\/(\d+)$/.exec(req.path);
  if (m) return { body: { name: `Planet ${m[1]}`, system_id: 30000142 } };
  m = /^\/universe\/types\/(\d+)$/.exec(req.path);
  if (m) return { body: { volume: VOLUME[Number(m[1])] ?? 0, capacity: CAPACITY[Number(m[1])] ?? 0 } };
  return undefined;
}

test("pi_forecast: soonest full first, local twins, errors isolated", async () => {
  const { ctx, unmatched } = fakeContext(handler, [FAY, GUS]);
  const r = await piForecast(ctx, undefined, 48, T0 + H);
  assert.deepEqual(unmatched, []);
  assert.equal(r.forecast_hours, 48);
  assert.equal(r.forecast_end, "2026-11-22T01:00:00Z");
  assert.equal(r.forecast_end_local, "2026-11-22T04:00:00+03:00");
  assert.equal(r.errors![0].character, "Gus Golf");
  assert.deepEqual(r.colonies.map((c) => c.planet), ["Planet 40000002", "Planet 40000001"]);

  const [full, fac] = r.colonies;
  assert.equal(full.as_of, "2026-11-20T00:00:00Z");
  assert.equal(full.extraction_ends, "2026-11-21T00:00:00Z");
  assert.equal(full.structures.length, 1, "the empty, unused launchpad is left out");
  const s = full.structures[0];
  assert.equal(s.structure, "Barren Launchpad");
  assert.equal(s.fill_percent_snapshot, 98.8);
  assert.ok(s.fill_percent_now! > s.fill_percent_snapshot!);
  assert.ok(s.full_at && s.full_at === full.first_full_at && s.hours_until_full! > 0);
  assert.match(s.full_at_local!, /\+03:00$/);
  assert.equal(full.production_ends, null, "no factories");
  assert.equal(full.lost_by_end[0].item, "Aqueous Liquids");

  assert.equal(fac.production_ends, "2026-11-20T01:00:00Z");
  assert.equal(fac.stopped_now, true);
  assert.deepEqual(fac.structures[0].contents_now, [{ item: "Water", amount: 40 }]);
  assert.equal(fac.first_full_at, null);
  assert.equal(fac.extraction_ends, null);
});

test("pi_forecast clamps the horizon", async () => {
  const { ctx } = fakeContext(handler, [FAY]);
  assert.equal((await piForecast(ctx, "fay", 10_000, T0)).forecast_hours, 336);
  assert.equal((await piForecast(ctx, "fay", 0, T0)).forecast_hours, 1);
});
