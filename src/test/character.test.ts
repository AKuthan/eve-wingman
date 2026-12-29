/**
 * Offline fixture tests for skill_queue, wallet, market_orders, assets and
 * industry_jobs: parsing, missing-scope errors, per-character isolation, asset
 * parent-chain resolution and the row limit. Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ASSET_ROW_LIMIT, assets, industryJobs, marketOrders, skillQueue, wallet } from "../character.js";
import { SCOPES } from "../config.js";
import { EsiClient } from "../esi.js";
import { NameResolver } from "../names.js";
import { toLocal } from "../time.js";
import { type FakeReply, type FakeRequest, character, fakeContext, fakeEsi, isoIn, namesReply } from "./fake.js";

// Local-time fields below are checked against the default zone.
delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [...SCOPES];
const DANA = character(2001, "Dana Delta", ALL);
const ELI = character(
  2002,
  "Eli Echo",
  ALL.filter((s) => s !== "esi-universe.read_structures.v1" && s !== "esi-industry.read_character_jobs.v1"),
);
const FINN = character(2003, "Finn Foxtrot", ["esi-planets.manage_planets.v1", "esi-skills.read_skills.v1"]);
const GUS = character(2004, "Gus Golf", ALL); // ESI answers 403 for everything (e.g. token revoked server-side)
const HUGE = character(2005, "Hugo Hotel", ALL);

const KEEPSTAR = 1_035_466_617_946;
const LOCKED = 1_040_000_000_001;
const JITA = 60003760;
const AMARR = 60008494;

const NAMES: Record<number, string> = {
  34: "Tritanium",
  35: "Pyerite",
  2393: "Bacteria",
  657: "Iteron Mark V",
  3467: "Small Secure Container",
  587: "Rifter",
  691: "Rifter Blueprint",
  1001: "Some Blueprint",
  3300: "Gunnery",
  3301: "Small Hybrid Turret",
  3302: "Navigation",
  [JITA]: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
  [AMARR]: "Amarr VIII (Oris) - Emperor Family Academy",
  30000142: "Jita",
};
for (let i = 1; i <= 250; i++) NAMES[60000000 + i] = `Station ${i}`;

const T = { done: isoIn(-1), s1: isoIn(2), s2: isoIn(50), m: isoIn(3), inv: isoIn(-1), rx: isoIn(-5), dl: isoIn(-10) };

const asset = (item_id: number, type_id: number, location_id: number, location_type: string, quantity = 1) => ({
  item_id,
  type_id,
  location_id,
  location_type,
  location_flag: "Hangar",
  quantity,
  is_singleton: quantity === 1,
});

const DANA_ASSETS = [
  asset(1001, 657, JITA, "station"), // ship in Jita hangar
  asset(1002, 3467, 1001, "item"), // container in the ship's cargo
  asset(1003, 34, 1002, "item", 500), // Tritanium in the container -> root Jita
  asset(1004, 34, JITA, "station", 1000),
  asset(1005, 34, KEEPSTAR, "item", 300), // in a structure (structure is not an asset) -> root Keepstar
  asset(1006, 587, 30000142, "solar_system"), // ship in space
];

const CHAR_DATA: Record<number, Record<string, unknown>> = {
  2001: {
    skillqueue: [
      { skill_id: 3302, queue_position: 0, finished_level: 3, finish_date: T.done },
      { skill_id: 3301, queue_position: 2, finished_level: 5, finish_date: T.s2 },
      { skill_id: 3300, queue_position: 1, finished_level: 4, finish_date: T.s1 },
    ],
    wallet: 1234.5,
    orders: [
      order(900, 2393, JITA, 110, false),
      order(901, 34, JITA, 5, true),
      order(902, 34, KEEPSTAR, 4.5, false),
      order(903, 34, AMARR, 4.4, false),
      order(904, 35, LOCKED, 9, false),
    ],
    "industry/jobs": [
      job(1, 1, 691, 587, "active", T.m),
      job(2, 8, 1001, 691, "active", T.inv),
      job(3, 9, 1001, undefined, "ready", T.rx),
      job(4, 1, 691, 587, "delivered", T.dl),
      job(5, 42, 691, 587, "active", T.s2),
    ],
  },
  2002: {
    skillqueue: [{ skill_id: 3300, queue_position: 0, finished_level: 2 }], // no finish_date -> paused
    wallet: 1000,
    orders: [order(910, 2393, JITA, 100, false), order(911, 34, KEEPSTAR, 4.6, false)],
    assets: [asset(2001, 34, JITA, "station", 7)],
  },
  2005: {
    skillqueue: [],
    assets: Array.from({ length: 250 }, (_, i) => asset(5000 + i, 34, 60000001 + i, "station", 250 - i)),
  },
};

// Jita 4-4 order books (region orders filtered by the code).
const BOOKS: Record<number, unknown[]> = {
  2393: [
    book(900, 2393, 110, false), // Dana's own order
    book(910, 2393, 100, false), // Eli's own order
    book(920, 2393, 100, false),
    book(921, 2393, 90, false, AMARR), // elsewhere: ignored
  ],
  34: [book(901, 34, 5, true), book(930, 34, 4.9, true), book(931, 34, 4.2, false)],
};

function order(order_id: number, type_id: number, location_id: number, price: number, is_buy_order: boolean) {
  return {
    order_id,
    type_id,
    location_id,
    region_id: 10000002,
    price,
    ...(is_buy_order && { is_buy_order: true, escrow: price * 10, min_volume: 1 }),
    volume_remain: 10,
    volume_total: 20,
    issued: "2026-11-20T12:00:00Z",
    duration: 90,
    range: is_buy_order ? "station" : "region",
    is_corporation: false,
  };
}
function book(order_id: number, type_id: number, price: number, is_buy_order: boolean, location_id = JITA) {
  return { order_id, type_id, location_id, price, is_buy_order, volume_remain: 1, volume_total: 1, duration: 90, issued: "2026-11-20T12:00:00Z", min_volume: 1, range: "region", system_id: 30000142 };
}
function job(job_id: number, activity_id: number, blueprint_type_id: number, product_type_id: number | undefined, status: string, end_date: string) {
  return {
    job_id,
    activity_id,
    blueprint_id: job_id * 10,
    blueprint_type_id,
    blueprint_location_id: JITA,
    output_location_id: JITA,
    facility_id: JITA,
    station_id: JITA,
    installer_id: 2001,
    runs: 10,
    status,
    duration: 3600,
    start_date: "2026-11-20T12:00:00Z",
    end_date,
    ...(product_type_id && { product_type_id }),
  };
}

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path === `/universe/structures/${KEEPSTAR}`) {
    assert.equal(req.auth, "Bearer fake-token-2001", "structure lookups only with a token that has the scope");
    return { body: { name: "Jita - Fake Keepstar", owner_id: 1, solar_system_id: 30000142 } };
  }
  if (req.path === `/universe/structures/${LOCKED}`) return { status: 403, body: { error: "Forbidden" } };
  if (req.path === "/markets/10000002/orders") return { body: BOOKS[Number(req.query.get("type_id"))] ?? [] };
  const m = /^\/characters\/(\d+)\/(.+)$/.exec(req.path);
  if (!m) return undefined;
  const id = Number(m[1]);
  if (req.auth !== `Bearer fake-token-${id}`) return { status: 401 };
  if (id === 2004) return { status: 403, body: { error: "token is not valid" } };
  if (m[2] === "assets" && id === 2001) {
    // Two pages with the same Last-Modified.
    const page = Number(req.query.get("page") ?? 1);
    const headers = { "x-pages": "2", "last-modified": "Sun, 22 Nov 2026 10:00:00 GMT" };
    return { body: page === 1 ? DANA_ASSETS.slice(0, 3) : DANA_ASSETS.slice(3), headers };
  }
  const data = CHAR_DATA[id]?.[m[2]];
  return data === undefined ? undefined : { body: data };
}

const errorOf = (r: { character: string }[], name: string) => {
  const c = r.find((x) => x.character === name) as { error?: string } | undefined;
  return c?.error;
};
const noCallsFor = (calls: FakeRequest[], id: number) =>
  assert.ok(!calls.some((c) => c.path.startsWith(`/characters/${id}/`)), `no ESI call for character ${id}`);

test("missing scope fails per character without touching the network", async () => {
  const { ctx, calls } = fakeContext(handler, [FINN]);
  for (const [fn, scope] of [
    [skillQueue, "esi-skills.read_skillqueue.v1"],
    [wallet, "esi-wallet.read_character_wallet.v1"],
    [marketOrders, "esi-markets.read_character_orders.v1"],
    [assets, "esi-assets.read_assets.v1"],
    [industryJobs, "esi-industry.read_character_jobs.v1"],
  ] as const) {
    const r = await fn(ctx, undefined);
    const err = errorOf(r.characters, FINN.name);
    assert.ok(err?.includes(scope) && err.includes("eve-wingman login"), `${fn.name}: ${err}`);
  }
  assert.deepEqual(calls, []);
});

test("skill_queue: current skill, queue end, finished entries dropped, paused and empty", async () => {
  const { ctx, unmatched } = fakeContext(handler, [DANA, ELI, HUGE, GUS, FINN]);
  const r = await skillQueue(ctx);
  assert.deepEqual(unmatched, []);
  const [dana, eli, hugo] = r.characters as any[];
  assert.equal(dana.paused, false);
  assert.equal(dana.empty, false);
  assert.equal(r.timezone, "Europe/Istanbul");
  assert.deepEqual(dana.current, {
    skill: "Gunnery",
    target_level: 4,
    finish_date: T.s1,
    finish_date_local: toLocal(T.s1, "Europe/Istanbul"),
    hours_left: dana.current.hours_left,
  });
  assert.equal(dana.queue_finish_date_local, toLocal(T.s2, "Europe/Istanbul"));
  assert.match(dana.queue[0].finish_date_local, /\+03:00$/);
  assert.ok(dana.current.hours_left > 1.9 && dana.current.hours_left <= 2);
  assert.equal(dana.queue_finish_date, T.s2);
  assert.equal(dana.queue_length, 2, "entry finished in the past is dropped");
  assert.deepEqual(
    dana.queue.map((q: any) => q.skill),
    ["Gunnery", "Small Hybrid Turret"],
  );
  assert.equal(eli.paused, true);
  assert.equal(eli.queue_finish_date, null);
  assert.equal(eli.current.finish_date, null);
  assert.equal(eli.current.finish_date_local, null, "paused: no local time either");
  assert.equal(eli.queue_finish_date_local, null);
  assert.equal(hugo.empty, true);
  assert.equal(hugo.current, null);
  assert.match(errorOf(r.characters, GUS.name)!, /403/);
  assert.match(errorOf(r.characters, FINN.name)!, /esi-skills.read_skillqueue.v1/);
});

test("wallet: balances per character and total; failures isolated", async () => {
  const { ctx } = fakeContext(handler, [DANA, ELI, GUS]);
  const r = await wallet(ctx);
  assert.deepEqual(
    r.characters.map((c) => ("balance" in c ? c.balance : "error")),
    [1234.5, 1000, "error"],
  );
  assert.equal(r.total, 2234.5);
  const one = await wallet(ctx, "eli");
  assert.equal(one.total, 1000);
});

test("market_orders: names, expiry, order-book comparison, structure names and negative cache", async () => {
  const { ctx, calls, unmatched } = fakeContext(handler, [DANA, ELI, GUS]);
  const r = await marketOrders(ctx);
  assert.deepEqual(unmatched, []);
  const dana = r.characters.find((c) => c.character === DANA.name) as any;
  const eli = r.characters.find((c) => c.character === ELI.name) as any;
  assert.match(errorOf(r.characters, GUS.name)!, /403/);

  const find = (c: any, item: string, side: string, loc?: string) =>
    c.orders.find((o: any) => o.item === item && o.side === side && (!loc || o.location === loc));
  const bactSell = find(dana, "Bacteria", "sell");
  assert.equal(bactSell.location, NAMES[JITA]);
  assert.equal(bactSell.best_price, 100);
  assert.equal(bactSell.outbid, true);
  assert.equal(bactSell.outbid_by, 10);
  assert.equal(bactSell.orders_ahead, 2, "Eli's order and one more; the cheaper one in Amarr does not count");
  assert.equal(bactSell.expires, "2027-02-18T12:00:00Z", "issued + 90 days");
  assert.equal(bactSell.expires_local, "2027-02-18T15:00:00+03:00");
  assert.equal(bactSell.issued, "2026-11-20T12:00:00Z", "UTC field kept");
  assert.equal(bactSell.issued_local, "2026-11-20T15:00:00+03:00");
  assert.equal(r.timezone, "Europe/Istanbul");
  assert.equal(bactSell.volume_remain, 10);
  assert.equal(bactSell.volume_total, 20);

  const tritBuy = find(dana, "Tritanium", "buy");
  assert.equal(tritBuy.best_price, 5);
  assert.equal(tritBuy.outbid, false);
  assert.equal(tritBuy.escrow, 50);

  const keep = find(dana, "Tritanium", "sell", "Jita - Fake Keepstar");
  assert.ok(keep, "structure name resolved with Dana's token");
  assert.equal(keep.outbid, null, "structure without public orders: not compared");
  assert.equal(keep.best_price, null);
  assert.match(keep.compare_unavailable, /not public/);
  const amarr = find(dana, "Tritanium", "sell", NAMES[AMARR]);
  assert.equal(amarr.outbid, false, "NPC station elsewhere is compared too; the cheaper Jita order does not count");
  assert.equal(amarr.best_price, 4.4);
  assert.equal(find(dana, "Pyerite", "sell").location, `Structure #${LOCKED}`, "403 structure falls back");

  // Eli lacks esi-universe.read_structures.v1: no structure request with his token (the handler
  // asserts the token on /universe/structures), but Dana's token resolves the name for him.
  assert.equal(find(eli, "Tritanium", "sell").location, "Jita - Fake Keepstar");
  const eliBact = find(eli, "Bacteria", "sell");
  assert.equal(eliBact.best_price, 100);
  assert.equal(eliBact.outbid, false, "an equal price elsewhere in the book is not an outbid");

  const bookCalls = calls.filter((c) => c.path === "/markets/10000002/orders").map((c) => c.query.get("type_id"));
  assert.deepEqual(bookCalls.sort(), ["2393", "34", "35"], "one order-book request per region and type across characters and orders");

  // The 403 structure is tried once with each character that has the scope (Dana, then Gus;
  // never Eli) and negatively cached per pair: a second call does not ask again.
  const lockedAuth = () => calls.filter((c) => c.path === `/universe/structures/${LOCKED}`).map((c) => c.auth);
  assert.deepEqual(lockedAuth().sort(), ["Bearer fake-token-2001", "Bearer fake-token-2004"]);
  await marketOrders(ctx, "dana");
  assert.equal(lockedAuth().length, 2);
});

test("assets: search follows container/ship chain to the root location; summary without search", async () => {
  const { ctx, unmatched, calls } = fakeContext(handler, [DANA, GUS, FINN]);
  const r = await assets(ctx, undefined, "trit");
  assert.deepEqual(unmatched, []);
  assert.equal(calls.filter((c) => c.path === "/characters/2001/assets").length, 2, "both pages fetched");
  const dana = r.characters.find((c) => c.character === DANA.name) as any;
  assert.match(errorOf(r.characters, GUS.name)!, /403/);
  assert.match(errorOf(r.characters, FINN.name)!, /esi-assets.read_assets.v1/);
  assert.deepEqual(dana.locations, [
    {
      location: NAMES[JITA],
      total_quantity: 1500,
      items: [
        { item: "Tritanium", quantity: 1000 },
        { item: "Tritanium", quantity: 500, container: "Small Secure Container" },
      ],
    },
    { location: "Jita - Fake Keepstar", total_quantity: 300, items: [{ item: "Tritanium", quantity: 300 }] },
  ]);
  assert.equal(dana.matches, 3);
  assert.ok(!r.truncated && !dana.truncated);

  const summary = await assets(ctx, "dana");
  const s = summary.characters[0] as any;
  assert.equal(s.total_items, 6);
  assert.deepEqual(s.locations, [
    { location: NAMES[JITA], distinct_types: 3, total_quantity: 1502 },
    { location: "Jita - Fake Keepstar", distinct_types: 1, total_quantity: 300 },
    { location: "Jita", distinct_types: 1, total_quantity: 1 },
  ]);
});

test(`assets: output is capped at ${ASSET_ROW_LIMIT} rows across characters`, async () => {
  const { ctx } = fakeContext(handler, [HUGE]);
  const r = await assets(ctx);
  assert.equal(r.rows_shown, ASSET_ROW_LIMIT);
  assert.equal(r.total_rows, 250);
  assert.equal(r.truncated, true);
  const h = r.characters[0] as any;
  assert.equal(h.locations.length, ASSET_ROW_LIMIT);
  assert.equal(h.location_count, 250);
  assert.equal(h.truncated, true);
  assert.equal(h.locations[0].location, "Station 1", "largest first");

  const { ctx: ctx2 } = fakeContext(handler, [ELI, HUGE]);
  const both = await assets(ctx2, undefined, "tritanium");
  assert.equal(both.rows_shown, ASSET_ROW_LIMIT);
  assert.equal(both.total_rows, 251);
  const [eli, hugo] = both.characters as any[];
  assert.equal(eli.locations.length, 1);
  assert.ok(!eli.truncated);
  assert.equal(
    hugo.locations.reduce((a: number, l: any) => a + l.items.length, 0),
    ASSET_ROW_LIMIT - 1,
  );
  assert.equal(hugo.truncated, true);
});

test("industry_jobs: activity names, ready flag, sorting, delivered dropped, scope isolation", async () => {
  const { ctx, unmatched } = fakeContext(handler, [DANA, ELI]);
  const r = await industryJobs(ctx);
  assert.deepEqual(unmatched, []);
  const dana = r.characters[0] as any;
  assert.match(errorOf(r.characters, ELI.name)!, /esi-industry.read_character_jobs.v1/);
  assert.equal(dana.count, 4, "delivered job dropped");
  assert.equal(dana.ready_count, 2);
  assert.equal(r.timezone, "Europe/Istanbul");
  for (const j of dana.jobs) assert.equal(j.end_date_local, toLocal(j.end_date, "Europe/Istanbul"));
  assert.deepEqual(
    dana.jobs.map((j: any) => [j.activity, j.product, j.status, j.ready, j.end_date]),
    [
      ["Reactions", "Some Blueprint", "ready", true, T.rx],
      ["Invention", "Rifter Blueprint", "active", true, T.inv],
      ["Manufacturing", "Rifter", "active", false, T.m],
      ["Activity 42", "Rifter", "active", false, T.s2],
    ],
  );
  assert.equal(dana.jobs[0].hours_left, 0);
  assert.ok(dana.jobs[2].hours_left > 2.9 && dana.jobs[2].hours_left <= 3);
  assert.equal(dana.jobs[2].location, NAMES[JITA]);
  assert.equal(dana.jobs[2].runs, 10);
});

// ---- player structure names across characters ------------------------------------------

const ORE_HUB = 1_050_000_000_001; // only Bo (2102) is on the ACL
const SECRET = 1_050_000_000_002; // nobody may read it
const AL = character(2101, "Al Alpha", ALL);
const BO = character(2102, "Bo Bravo", ALL);
const CY = character(2103, "Cy Charlie", ALL.filter((s) => s !== "esi-universe.read_structures.v1"));
const DI = character(2104, "Di Delta", ALL);

function structureHandler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path.startsWith("/universe/structures/")) {
    assert.notEqual(req.auth, "Bearer fake-token-2103", "no structure request with a token lacking the scope");
  }
  if (req.path === `/universe/structures/${ORE_HUB}`) {
    return req.auth === "Bearer fake-token-2102"
      ? { body: { name: "Ore Hub", owner_id: 1, solar_system_id: 30000142 } }
      : { status: 403, body: { error: "Forbidden" } };
  }
  if (req.path === `/universe/structures/${SECRET}`) return { status: 403, body: { error: "Forbidden" } };
  if (req.path === "/markets/10000002/orders") return { body: [] };
  if (req.path === "/characters/2101/orders" && req.auth === "Bearer fake-token-2101") {
    return { body: [order(950, 34, ORE_HUB, 5, false), order(951, 35, SECRET, 9, false)] };
  }
  return undefined;
}

const structureAuths = (calls: FakeRequest[], id: number) =>
  calls.filter((c) => c.path === `/universe/structures/${id}`).map((c) => c.auth);

test("structure names: falls back to the next character with the scope, in login order", async () => {
  const { ctx, calls, unmatched } = fakeContext(structureHandler, [CY, AL, BO, DI]);
  const r = await marketOrders(ctx, "al");
  assert.deepEqual(unmatched, []);
  const al = r.characters[0] as any;
  assert.equal(al.orders.find((o: any) => o.item === "Tritanium").location, "Ore Hub", "resolved with Bo's token");
  // Requester first, then the others in login order; Cy (no scope) skipped, Di not needed.
  assert.deepEqual(structureAuths(calls, ORE_HUB), ["Bearer fake-token-2101", "Bearer fake-token-2102"]);

  // The resolved name is shared: no further structure requests for it.
  await marketOrders(ctx, "al");
  assert.equal(structureAuths(calls, ORE_HUB).length, 2);
});

test("structure names: all characters refuse -> placeholder, each pair asked once", async () => {
  const { ctx, calls } = fakeContext(structureHandler, [AL, BO, CY, DI]);
  const r = await marketOrders(ctx, "al");
  const al = r.characters[0] as any;
  assert.equal(al.orders.find((o: any) => o.item === "Pyerite").location, `Structure #${SECRET}`);
  assert.deepEqual(structureAuths(calls, SECRET), [
    "Bearer fake-token-2101",
    "Bearer fake-token-2102",
    "Bearer fake-token-2104",
  ]);
  await marketOrders(ctx, "al");
  assert.equal(structureAuths(calls, SECRET).length, 3, "every refusal is cached");
});

test("structure names: negative cache is per character+structure pair", async () => {
  const fake = fakeEsi(structureHandler);
  const names = new NameResolver(new EsiClient(8, fake.fetchImpl), null);
  const acc = (id: number) => ({ key: id, token: async () => `fake-token-${id}` });

  assert.equal(await names.structure(ORE_HUB, [acc(2101)]), `Structure #${ORE_HUB}`);
  assert.equal(await names.structure(ORE_HUB, [acc(2101)]), `Structure #${ORE_HUB}`);
  assert.deepEqual(structureAuths(fake.calls, ORE_HUB), ["Bearer fake-token-2101"], "Al's refusal cached");

  // Al's refusal does not block Bo: the pair (Bo, ORE_HUB) is still asked.
  assert.equal(await names.structure(ORE_HUB, [acc(2101), acc(2102)]), "Ore Hub");
  assert.deepEqual(structureAuths(fake.calls, ORE_HUB), ["Bearer fake-token-2101", "Bearer fake-token-2102"]);

  // A refusal for one structure does not block the same character elsewhere.
  assert.equal(await names.structure(SECRET, [acc(2102)]), `Structure #${SECRET}`);
  assert.deepEqual(structureAuths(fake.calls, SECRET), ["Bearer fake-token-2102"]);

  // No access list: no request at all.
  assert.equal(await names.structure(SECRET + 1), `Structure #${SECRET + 1}`);
  assert.equal(structureAuths(fake.calls, SECRET + 1).length, 0);
});
