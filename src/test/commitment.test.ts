/**
 * Offline fixture tests for the weekly commitment (src/commitment.ts): week bounds, the
 * --item parser, and what counts as delivered, in a contract, in a hangar and on planets.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTRACT_SCOPE } from "../buyback.js";
import { parseCommitmentItems, piCommitment, weekBounds } from "../commitment.js";
import { JITA_44_STATION_ID } from "../tools.js";
import { type FakeReply, type FakeRequest, character, fakeContext, isoIn, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const PLANETS = "esi-planets.manage_planets.v1";
const ASSETS = "esi-assets.read_assets.v1";
const ANN = character(5001, "Ann Able", [PLANETS, ASSETS, CONTRACT_SCOPE]);
const BEN = character(5002, "Ben Baker", [PLANETS]);
const EVE = character(5003, "Eve Out", [PLANETS, ASSETS, CONTRACT_SCOPE]);
const IZUMI = 9001;
const CARL = 9002;

const TYPES: Record<string, number> = { Water: 3645, Bacteria: 2393, Oxygen: 3683, Proteins: 2395 };
const NAMES: Record<number, string> = {
  ...Object.fromEntries(Object.entries(TYPES).map(([n, id]) => [id, n])),
  [ANN.id]: ANN.name,
  [IZUMI]: "Izumi Buyer",
  [CARL]: "Carl Other",
  [JITA_44_STATION_ID]: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
  30000142: "Jita",
  2544: "Barren Launchpad",
};

const now = Date.now();
const week = weekBounds(now);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const THIS_WEEK = iso((week.start + now) / 2);
const LAST_WEEK = iso(week.start - 3_600_000);

const contract = (contract_id: number, extra: object) => ({
  contract_id,
  issuer_id: ANN.id,
  issuer_corporation_id: 98000001,
  assignee_id: IZUMI,
  acceptor_id: IZUMI,
  type: "item_exchange",
  status: "finished",
  for_corporation: false,
  availability: "personal",
  date_issued: THIS_WEEK,
  date_expired: isoIn(100),
  price: 1,
  volume: 10,
  start_location_id: JITA_44_STATION_ID,
  ...extra,
});
const CONTRACTS = [
  contract(1, {}),
  contract(2, { status: "outstanding", acceptor_id: 0 }),
  contract(3, { date_issued: LAST_WEEK }),
  contract(4, { status: "rejected" }),
  contract(5, { assignee_id: CARL, acceptor_id: CARL }),
  contract(6, { issuer_id: IZUMI, assignee_id: ANN.id, acceptor_id: ANN.id }),
];
const item = (type_id: number, quantity: number) => ({ record_id: type_id, type_id, quantity, is_included: true, is_singleton: false });
const ITEMS: Record<number, unknown[]> = {
  1: [item(TYPES.Water, 400)],
  2: [item(TYPES.Water, 100), item(TYPES.Oxygen, 100)],
  3: [item(TYPES.Water, 5000)],
  4: [item(TYPES.Water, 7000)],
  5: [item(TYPES.Water, 3000)],
  6: [item(TYPES.Water, 9000)],
};

const asset = (item_id: number, type_id: number, quantity: number) => ({ item_id, type_id, quantity, location_id: JITA_44_STATION_ID, location_type: "station", location_flag: "Hangar", is_singleton: false });
const ASSET_LIST: Record<number, unknown[]> = {
  [ANN.id]: [asset(1, TYPES.Water, 150), asset(2, TYPES.Water, 50), asset(3, TYPES.Bacteria, 600), asset(4, 587, 1)],
};
const STORED: Record<number, number> = { [ANN.id]: 300, [BEN.id]: 50 };

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/ids") {
    const byLower = new Map(Object.entries(TYPES).map(([n, id]) => [n.toLowerCase(), { id, name: n }]));
    const hits = (req.body as string[]).map((n) => byLower.get(n.toLowerCase())).filter(Boolean);
    return { body: hits.length ? { inventory_types: hits } : {} };
  }
  if (req.path === "/universe/names") return namesReply(NAMES, req);
  if (req.path === "/markets/10000002/orders") return { body: [] };
  let m = /^\/universe\/types\/(\d+)$/.exec(req.path);
  if (m) return { body: Number(m[1]) === 2544 ? { volume: 0, capacity: 10000 } : { volume: 0.5 } };
  m = /^\/universe\/planets\/(\d+)$/.exec(req.path);
  if (m) return { body: { name: `Planet ${m[1]}` } };
  m = /^\/characters\/(\d+)\/planets$/.exec(req.path);
  if (m) return { body: [{ planet_id: 40000001, planet_type: "barren", solar_system_id: 30000142, upgrade_level: 4, num_pins: 1, last_update: isoIn(-2) }] };
  m = /^\/characters\/(\d+)\/planets\/\d+$/.exec(req.path);
  if (m) return { body: { links: [], routes: [], pins: [{ pin_id: 1, type_id: 2544, contents: [{ type_id: TYPES.Water, amount: STORED[Number(m[1])] }] }] } };
  m = /^\/characters\/(\d+)\/assets$/.exec(req.path);
  if (m) return { body: ASSET_LIST[Number(m[1])] ?? [], headers: { "x-pages": "1" } };
  m = /^\/characters\/(\d+)\/contracts$/.exec(req.path);
  if (m) return { body: Number(m[1]) === ANN.id ? CONTRACTS : [], headers: { "x-pages": "1" } };
  m = /^\/characters\/\d+\/contracts\/(\d+)\/items$/.exec(req.path);
  if (m) return { body: ITEMS[Number(m[1])] ?? [] };
  return undefined;
}

test("weekBounds: Monday 00:00 to Monday 00:00 in the local zone", () => {
  const start = Date.parse("2026-11-22T21:00:00Z"); // Monday 23 Nov 00:00 in Istanbul
  for (const t of ["2026-11-25T12:00:00Z", "2026-11-22T21:00:00Z", "2026-11-29T20:59:59Z"]) {
    assert.deepEqual(weekBounds(Date.parse(t), "Europe/Istanbul"), { start, end: start + 7 * 86_400_000 }, t);
  }
  assert.equal(weekBounds(Date.parse("2026-11-22T20:59:59Z"), "Europe/Istanbul").end, start, "Sunday night belongs to the week before");
  assert.equal(weekBounds(Date.parse("2026-11-25T12:00:00Z"), "UTC").start, Date.parse("2026-11-23T00:00:00Z"));
});

test("parseCommitmentItems: name=quantity, thousands separators, refusals", () => {
  assert.deepEqual(parseCommitmentItems(["Water=26880", " Reactive Metals = 6.720 ", "A=B=1,000"]), [
    { item: "Water", quantity: 26880 },
    { item: "Reactive Metals", quantity: 6720 },
    { item: "A=B", quantity: 1000 },
  ]);
  for (const bad of ["Water", "=5", "Water=", "Water=0", "Water=-5", "Water=abc", "Water=1.5e3"]) assert.throws(() => parseCommitmentItems([bad]), /--item/, bad);
  assert.throws(() => parseCommitmentItems(["Water=1", "water=2"]), /twice/);
  assert.throws(() => parseCommitmentItems(Array.from({ length: 31 }, (_, i) => `Item ${i}=1`)), /At most 30/);
});

test("pi commitment: nothing saved", async () => {
  const { ctx, calls } = fakeContext(handler, [ANN]);
  assert.deepEqual(await piCommitment(ctx, undefined), { configured: false });
  assert.deepEqual(await piCommitment(ctx, { items: [] }), { configured: false });
  assert.equal(calls.length, 0);
});

test("pi commitment: contracts, hangars and planets of the counted characters", async () => {
  const { ctx, calls, unmatched } = fakeContext(handler, [ANN, BEN, EVE]);
  const r = await piCommitment(
    ctx,
    {
      label: "Weekly PI",
      to: "izumi",
      exclude: ["eve out"],
      items: [
        { item: "water", quantity: 1000 },
        { item: "Bacteria", quantity: 500 },
        { item: "Oxygen", quantity: 100 },
        { item: "Proteins", quantity: 50 },
        { item: "Nonsense", quantity: 5 },
      ],
    },
    now,
  );
  assert.ok(r.configured);
  assert.deepEqual(unmatched, []);
  assert.deepEqual([r.label, r.to, r.characters, r.excluded], ["Weekly PI", "izumi", [ANN.name, BEN.name], [EVE.name]]);
  assert.deepEqual([Date.parse(r.week_start), Date.parse(r.week_end)], [week.start, week.end]);
  assert.match(r.week_end_local!, /T00:00:00\+03:00$/);
  assert.ok(r.hours_left > 0 && r.hours_left <= 168);
  assert.deepEqual(calls.filter((c) => c.path.includes(`/${EVE.id}/`) && /planets|assets/.test(c.path)), [], "an excluded character's stock is not even fetched");

  const [water, bacteria, oxygen, proteins, nonsense] = r.items as any[];
  assert.deepEqual(water, {
    item: "Water",
    quantity: 1000,
    delivered: 400, // contract 1; last week's, the rejected one, the one to somebody else and the received one are left out
    in_contract: 100,
    in_hangar: 200,
    on_planets: 350, // Ann 300 + Ben 50
    on_planets_week_end: 350,
    have: 1050,
    projected: 1050,
    missing: 0,
    missing_projected: 0,
    status: "on_planets",
  });
  assert.deepEqual([bacteria.status, bacteria.in_hangar, bacteria.have], ["ready", 600, 600]);
  assert.deepEqual([oxygen.status, oxygen.in_contract], ["contracted", 100]);
  assert.deepEqual([proteins.status, proteins.missing, proteins.missing_projected], ["short", 50, 50]);
  assert.deepEqual(nonsense, { item: "Nonsense", quantity: 5, status: "unknown_item" });
  assert.equal(r.contracts_counted, 2);
  assert.deepEqual(r.not_counted, { planets: [], hangar: [BEN.name], contracts: [BEN.name] });
  assert.equal(r.errors, undefined);
});

test("pi commitment: a source that fails is reported and the rest still counts", async () => {
  const failing = (req: FakeRequest) => (/\/assets$/.test(req.path) ? { status: 403, body: { error: "forbidden" } } : handler(req));
  const { ctx } = fakeContext(failing, [ANN]);
  const r = await piCommitment(ctx, { items: [{ item: "Water", quantity: 100 }] }, now);
  assert.ok(r.configured);
  assert.deepEqual(r.errors!.map((e) => [e.source, e.character]), [["hangar", ANN.name]]);
  const [water] = r.items as any[];
  // Without `to`, the contract to somebody else counts too.
  assert.deepEqual([water.delivered, water.in_hangar, water.on_planets, water.status], [3400, 0, 300, "delivered"]);
});
