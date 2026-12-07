/**
 * Offline fixture tests for blueprint_cost: ME rounding per job, copies vs originals,
 * Jita pricing and fees, job cost estimate, missing prices, skipped blueprints, ranking.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCC_SURCHARGE, blueprintCost, materialsForJob } from "../blueprintCost.js";
import { SCOPES } from "../config.js";
import type { RefBlueprint } from "../ref.js";
import { type FakeReply, type FakeRequest, character, fakeContext, fakeRef, namesReply } from "./fake.js";

const ALL = [...SCOPES];
const MIA = character(5001, "Mia Mike", ALL);
const NED = character(5002, "Ned November", ALL);
const OLA = character(5003, "Ola Oscar", ALL.filter((s) => s !== "esi-characters.read_blueprints.v1"));

const JITA = 60003760;
const UADELAH = 30002999;
const [WIDGET_BP, GADGET_BP, RELIC_BP, ODD_BP, BROKEN_BP] = [801, 802, 803, 804, 805];
const [WIDGET, GADGET, ODD, TRIT, PYE, RARE] = [901, 902, 904, 34, 35, 999];

const NAMES: Record<number, string> = {
  [WIDGET_BP]: "Widget Blueprint",
  [GADGET_BP]: "Gadget Blueprint",
  [RELIC_BP]: "Ancient Relic",
  [ODD_BP]: "Oddity Blueprint",
  [BROKEN_BP]: "Broken Blueprint",
  [WIDGET]: "Widget",
  [GADGET]: "Gadget",
  [ODD]: "Oddity",
  [TRIT]: "Tritanium",
  [PYE]: "Pyerite",
  [RARE]: "Rare Part",
};

const mats = (...xs: [number, number][]) => Object.fromEntries(xs.map(([type_id, quantity]) => [type_id, { type_id, quantity }]));
const REF: Record<number, RefBlueprint | number> = {
  [WIDGET_BP]: { blueprint_type_id: WIDGET_BP, activities: { manufacturing: { time: 3600, materials: mats([TRIT, 100], [PYE, 3]), products: mats([WIDGET, 1]) } } },
  [GADGET_BP]: { blueprint_type_id: GADGET_BP, activities: { manufacturing: { time: 1800, materials: mats([TRIT, 10]), products: mats([GADGET, 5]) } } },
  [RELIC_BP]: { blueprint_type_id: RELIC_BP, activities: { invention: { time: 1 } } },
  [ODD_BP]: { blueprint_type_id: ODD_BP, activities: { manufacturing: { time: 60, materials: mats([RARE, 2], [TRIT, 1]), products: mats([ODD, 1]) } } },
  [BROKEN_BP]: 500,
};

const bp = (item_id: number, type_id: number, quantity: number, runs: number, me = 0) => ({
  item_id,
  type_id,
  location_id: JITA,
  location_flag: "Hangar",
  quantity,
  runs,
  material_efficiency: me,
  time_efficiency: 0,
});
const BPS: Record<number, unknown[]> = {
  5001: [bp(1, WIDGET_BP, -2, 3), bp(2, WIDGET_BP, -2, 3), bp(3, WIDGET_BP, -2, 2, 10), bp(4, GADGET_BP, -1, -1, 10), bp(5, RELIC_BP, -2, 1), bp(6, BROKEN_BP, -2, 1)],
  5002: [bp(7, WIDGET_BP, -2, 1), bp(8, ODD_BP, -2, 4), bp(9, GADGET_BP, -1, -1, 4)],
};

const order = (type_id: number, price: number, is_buy_order: boolean, location_id = JITA) => ({
  order_id: type_id * 10 + (is_buy_order ? 1 : 0),
  type_id,
  location_id,
  price,
  is_buy_order,
  volume_remain: 1000,
});
const BOOKS: Record<number, unknown[]> = {
  [TRIT]: [order(TRIT, 5, false), order(TRIT, 4, true), order(TRIT, 1, false, 60008494)],
  [PYE]: [order(PYE, 10, false)],
  [WIDGET]: [order(WIDGET, 1000, false), order(WIDGET, 800, true)],
  [GADGET]: [order(GADGET, 30, false), order(GADGET, 20, true)],
  [ODD]: [order(ODD, 500, false)],
  [RARE]: [order(RARE, 50, true)], // nobody sells it
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path === "/universe/ids" && req.method === "POST") {
    return { body: (req.body as string[])[0].toLowerCase() === "uadelah" ? { systems: [{ id: UADELAH, name: "Uadelah" }] } : {} };
  }
  if (req.path === "/industry/systems") {
    return { body: [{ solar_system_id: UADELAH, cost_indices: [{ activity: "manufacturing", cost_index: 0.06 }, { activity: "copying", cost_index: 0.5 }] }] };
  }
  if (req.path === "/markets/prices") return { body: [{ type_id: TRIT, adjusted_price: 4 }, { type_id: PYE, adjusted_price: 8 }, { type_id: RARE }] };
  if (req.path === "/markets/10000002/orders") return { body: BOOKS[Number(req.query.get("type_id"))] ?? [], headers: { "x-pages": "1" } };
  const m = /^\/characters\/(\d+)\/(blueprints|skills)$/.exec(req.path);
  if (m?.[2] === "blueprints") return { body: BPS[Number(m[1])] ?? [], headers: { "x-pages": "1" } };
  // Accounting 5, Broker Relations 5 for Mia: 3.375% tax, 1.5% broker; Ned untrained.
  if (m?.[2] === "skills") return { body: { total_sp: 1, skills: m[1] === "5001" ? [{ skill_id: 16622, active_skill_level: 5 }, { skill_id: 3446, active_skill_level: 5 }] : [] } };
  return undefined;
}

const run = (opts: Parameters<typeof blueprintCost>[1] = {}, chars = [MIA, NED]) => {
  const f = fakeContext(handler, chars, undefined, REF);
  return blueprintCost(f.ctx, opts).then((r) => ({ r: r as any, ...f }));
};
const row = (r: any, name: string) => r.blueprints.find((b: any) => b.blueprint === name);

test("materialsForJob: ME is applied per job, rounded up, never below one unit per run", () => {
  assert.equal(materialsForJob(100, 3, 0), 300);
  assert.equal(materialsForJob(100, 2, 10), 180);
  assert.equal(materialsForJob(3, 2, 10), 6, "5.4 rounds up");
  assert.equal(materialsForJob(1, 5, 10), 5, "at least one per run");
  assert.equal(materialsForJob(10, 1, 4), 10, "9.6 rounds up");
  assert.equal(materialsForJob(3, 100, 10), 270, "no float drift");
});

test("blueprint_cost: copies sum every run across characters, with ME per copy", async () => {
  const { r, unmatched } = await run({ search: "widget" });
  assert.deepEqual(unmatched, []);
  assert.deepEqual([r.blueprints_owned, r.matched, r.total_rows], [5, 1, 1]);
  const w = r.blueprints[0];
  assert.deepEqual([w.kind, w.product, w.runs, w.units_per_run, w.hours_per_run], ["copy", "Widget", 9, 1, 1]);
  assert.deepEqual(w.owners, [{ character: "Mia Mike", runs: 8 }, { character: "Ned November", runs: 1 }]);
  // Tritanium 300 + 300 + 180 + 100 = 880; Pyerite 9 + 9 + 6 + 3 = 27.
  assert.deepEqual(w.materials, [
    { item: "Tritanium", quantity: 880, unit_price: 5, cost: 4400 },
    { item: "Pyerite", quantity: 27, unit_price: 10, cost: 270 },
  ]);
  const revenue = 9 * 1000 * (1 - 0.03375 - 0.015);
  assert.deepEqual(w.total, { material_cost: 4670, job_cost: null, revenue, profit: revenue - 4670 });
  assert.equal(w.per_run.material_cost, 518.89);
  assert.equal(w.per_run.profit, Math.round(((revenue - 4670) / 9) * 100) / 100);
  assert.equal(w.margin_percent, Math.round(((revenue - 4670) / 4670) * 1000) / 10);
  assert.deepEqual(r.fees, { sales_tax_percent: 3.375, broker_fee_percent: 1.5, source: "Mia Mike" });
  assert.equal(r.system, null);
  assert.match(r.note, /No system given/);
});

test("blueprint_cost: an original is priced per run at its best ME, buy basis skips the broker fee", async () => {
  const { r } = await run({ search: "gadget", basis: "buy" });
  const g = r.blueprints[0];
  assert.deepEqual([g.kind, g.runs, g.total, g.units_per_run], ["original", null, undefined, 5]);
  assert.deepEqual(g.owners, [{ character: "Mia Mike" }, { character: "Ned November" }]);
  assert.deepEqual(g.materials, [{ item: "Tritanium", quantity: 9, unit_price: 5, cost: 45 }]);
  assert.deepEqual([g.product_sell_min, g.product_buy_max], [30, 20]);
  assert.equal(g.per_run.revenue, 96.63, "5 x 20 x (1 - 3.375%)");
  assert.equal(g.per_run.profit, 51.63);
});

test("blueprint_cost: system adds an estimated job cost from adjusted prices and the cost index", async () => {
  const { r } = await run({ search: "widget", system: " uadelah " });
  assert.deepEqual(r.system, { name: "Uadelah", manufacturing_cost_index: 0.06, scc_surcharge: SCC_SURCHARGE });
  const w = r.blueprints[0];
  const job = (100 * 4 + 3 * 8) * 9 * (0.06 + SCC_SURCHARGE);
  assert.equal(w.total.job_cost, Math.round(job * 100) / 100);
  assert.equal(w.total.profit, Math.round((9 * 1000 * (1 - 0.04875) - 4670 - job) * 100) / 100);
  await assert.rejects(run({ system: "Nowhere" }), /Unknown solar system "Nowhere"/);
});

test("blueprint_cost: ranking, missing prices, skipped blueprints and per-character errors", async () => {
  const { r, refCalls } = await run({ withMaterials: false }, [MIA, NED, OLA]);
  assert.deepEqual(r.blueprints.map((b: any) => b.blueprint), ["Widget Blueprint", "Gadget Blueprint", "Oddity Blueprint"]);
  assert.equal(r.blueprints[0].materials, undefined, "materials are left out on request");
  const odd = row(r, "Oddity Blueprint");
  assert.deepEqual(odd.missing_prices, ["Rare Part"]);
  assert.equal(odd.thin_market, true, "no buy order at all");
  assert.equal(row(r, "Widget Blueprint").thin_market, undefined, "800 of 1000 is a normal spread");
  assert.deepEqual([odd.total.profit, odd.per_run.profit, odd.margin_percent], [null, null, null]);
  assert.equal(odd.total.material_cost, 20, "the priced part is still summed");
  assert.deepEqual(r.skipped.map((s: any) => s.blueprint), ["Ancient Relic", "Broken Blueprint"]);
  assert.match(r.skipped[0].reason, /no manufacturing data/);
  assert.match(r.skipped[1].reason, /EVE Ref 500/);
  assert.deepEqual(r.errors.map((e: any) => e.character), ["Ola Oscar"]);
  assert.match(r.errors[0].error, /esi-characters.read_blueprints.v1/);
  assert.equal(refCalls.filter((id) => id === WIDGET_BP).length, 1, "one EVE Ref request per blueprint type");

  const limited = (await run({ limit: 1 })).r;
  assert.deepEqual([limited.rows_shown, limited.total_rows, limited.truncated], [1, 3, true]);
  assert.ok(Array.isArray(limited.blueprints[0].materials), "short lists show their materials");
});

test("RefClient: caches hits and 404s, retries server errors, does not cache failures", async () => {
  const table: Record<number, RefBlueprint | number> = { 1: { blueprint_type_id: 1 }, 2: 503 };
  const { client, calls } = fakeRef(table);
  assert.deepEqual(await Promise.all([client.blueprint(1), client.blueprint(1)]), [{ blueprint_type_id: 1 }, { blueprint_type_id: 1 }]);
  assert.equal(await client.blueprint(9), null);
  assert.equal(await client.blueprint(9), null);
  assert.deepEqual(calls, [1, 9]);
  await assert.rejects(client.blueprint(2), /EVE Ref 503/);
  assert.equal(calls.filter((id) => id === 2).length, 3, "two retries");
  table[2] = { blueprint_type_id: 2 };
  assert.deepEqual(await client.blueprint(2), { blueprint_type_id: 2 });
});
