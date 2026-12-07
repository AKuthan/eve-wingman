/**
 * Offline fixture tests for blueprints: BPO / BPC detection, runs, ME / TE, grouping,
 * location through containers, search and kind filters, missing scope, row limit.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BLUEPRINT_ROW_LIMIT, BLUEPRINT_SCOPE, blueprintKind, blueprints } from "../blueprints.js";
import { SCOPES } from "../config.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

const ALL = [...SCOPES];
const IDA = character(4001, "Ida India", ALL);
const JON = character(4002, "Jon Juliet", ALL.filter((s) => s !== "esi-assets.read_assets.v1"));
const KAI = character(4003, "Kai Kilo", ALL.filter((s) => s !== BLUEPRINT_SCOPE));
const LEO = character(4004, "Leo Lima", ALL);

const JITA = 60003760;
const AMARR = 60008494;
const SHIP = 9001; // Badger in Jita
const BOX = 9002; // container in Amarr

const NAMES: Record<number, string> = {
  691: "Rifter Blueprint",
  692: "Zeugma Integrated Analyzer Blueprint",
  693: "Ligature Integrated Analyzer Blueprint",
  648: "Badger",
  3467: "Small Secure Container",
  [JITA]: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
  [AMARR]: "Amarr VIII (Oris) - Emperor Family Academy",
};
for (let i = 0; i < 250; i++) NAMES[70000 + i] = `Bulk ${String(i).padStart(3, "0")} Blueprint`;

const bp = (item_id: number, type_id: number, location_id: number, quantity: number, runs: number, me = 0, te = 0) => ({
  item_id,
  type_id,
  location_id,
  location_flag: "Hangar",
  quantity,
  runs,
  material_efficiency: me,
  time_efficiency: te,
});
const asset = (item_id: number, type_id: number, location_id: number, location_type: string) => ({
  item_id,
  type_id,
  location_id,
  location_type,
  location_flag: "Hangar",
  quantity: 1,
  is_singleton: true,
});

const IDA_BPS = [
  bp(101, 691, JITA, -1, -1, 10, 20), // BPO in the hangar
  bp(102, 692, SHIP, -2, 1), // two identical BPCs in the ship
  bp(103, 692, SHIP, -2, 1),
  bp(104, 692, SHIP, -2, 3, 2, 4), // same type, other runs / ME / TE
  bp(105, 693, BOX, -2, 5), // BPC in a container in Amarr
  bp(106, 691, JITA, 4, -1), // a stack of four unresearched BPOs
];

const DATA: Record<number, Record<string, unknown[]>> = {
  4001: {
    blueprints: IDA_BPS,
    assets: [
      asset(SHIP, 648, JITA, "station"),
      asset(BOX, 3467, AMARR, "station"),
      ...IDA_BPS.map((b) => asset(b.item_id, b.type_id, b.location_id, b.location_id === JITA ? "station" : "item")),
    ],
  },
  4002: { blueprints: [bp(201, 693, JITA, -2, 2)] },
  4004: { blueprints: Array.from({ length: 250 }, (_, i) => bp(300 + i, 70000 + i, JITA, -2, 1)), assets: [] },
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  const m = /^\/characters\/(\d+)\/(blueprints|assets)$/.exec(req.path);
  if (!m) return undefined;
  const body = DATA[Number(m[1])]?.[m[2]];
  return body ? { body, headers: { "x-pages": "1" } } : undefined;
}

const rowsOf = (c: any) => c.blueprints.map((b: any) => [b.blueprint, b.kind, b.runs, b.me, b.te, b.count, b.location, b.container ?? null]);

test("blueprintKind: -2 is a copy, -1 and stacks are originals", () => {
  assert.equal(blueprintKind({ quantity: -2 }), "copy");
  assert.equal(blueprintKind({ quantity: -1 }), "original");
  assert.equal(blueprintKind({ quantity: 7 }), "original");
});

test("blueprints: kinds, runs, ME / TE, grouping and locations through containers", async () => {
  const { ctx, unmatched } = fakeContext(handler, [IDA]);
  const r = await blueprints(ctx);
  assert.deepEqual(unmatched, []);
  const [ida] = r.characters as any[];
  assert.equal(ida.originals, 5);
  assert.equal(ida.copies, 4);
  assert.equal(ida.rows, 5);
  assert.equal(ida.location_note, undefined);
  assert.deepEqual(rowsOf(ida), [
    ["Ligature Integrated Analyzer Blueprint", "copy", 5, 0, 0, 1, NAMES[AMARR], "Small Secure Container"],
    ["Rifter Blueprint", "original", null, 10, 20, 1, NAMES[JITA], null],
    ["Rifter Blueprint", "original", null, 0, 0, 4, NAMES[JITA], null],
    ["Zeugma Integrated Analyzer Blueprint", "copy", 3, 2, 4, 1, NAMES[JITA], "Badger"],
    ["Zeugma Integrated Analyzer Blueprint", "copy", 1, 0, 0, 2, NAMES[JITA], "Badger"],
  ]);
  assert.equal(r.rows_shown, 5);
  assert.equal(r.total_rows, 5);
  assert.equal(r.truncated, undefined);
});

test("blueprints: search and kind filters", async () => {
  const { ctx } = fakeContext(handler, [IDA]);
  const found = (await blueprints(ctx, undefined, "  ANALYZER ")).characters[0] as any;
  assert.deepEqual([found.originals, found.copies, found.rows], [0, 4, 3]);
  const originals = (await blueprints(ctx, undefined, undefined, "original")).characters[0] as any;
  assert.deepEqual([originals.originals, originals.copies], [5, 0]);
  assert.ok(originals.blueprints.every((b: any) => b.kind === "original" && b.runs === null));
  const none = await blueprints(ctx, undefined, "analyzer", "original");
  assert.deepEqual((none.characters[0] as any).blueprints, []);
  assert.deepEqual([none.search, none.kind, none.total_rows], ["analyzer", "original", 0]);
});

test("blueprints: without the assets scope no assets call is made and the note says so", async () => {
  const { ctx, calls, unmatched } = fakeContext(handler, [JON]);
  const [jon] = (await blueprints(ctx)).characters as any[];
  assert.deepEqual(unmatched, []);
  assert.ok(!calls.some((c) => c.path.endsWith("/assets")));
  assert.deepEqual(rowsOf(jon), [["Ligature Integrated Analyzer Blueprint", "copy", 2, 0, 0, 1, NAMES[JITA], null]]);
  assert.match(jon.location_note, /esi-assets.read_assets.v1/);
});

test("blueprints: missing scope is a per-character error without a request", async () => {
  const { ctx, calls } = fakeContext(handler, [KAI, JON]);
  const r = await blueprints(ctx);
  const [kai, jon] = r.characters as any[];
  assert.ok(kai.error.includes(BLUEPRINT_SCOPE) && kai.error.includes("eve-wingman login"), kai.error);
  assert.ok(!calls.some((c) => c.path.startsWith(`/characters/${KAI.id}/`)));
  assert.equal(jon.copies, 1, "the other character still loads");
});

test("blueprints: output stops at the row limit", async () => {
  const { ctx } = fakeContext(handler, [LEO, IDA]);
  const r = await blueprints(ctx);
  const [leo, ida] = r.characters as any[];
  assert.equal(leo.copies, 250, "totals count everything");
  assert.equal(leo.blueprints.length, BLUEPRINT_ROW_LIMIT);
  assert.equal(leo.truncated, true);
  assert.deepEqual(ida.blueprints, []);
  assert.equal(ida.truncated, true);
  assert.deepEqual([r.rows_shown, r.total_rows, r.truncated], [BLUEPRINT_ROW_LIMIT, 255, true]);
});
