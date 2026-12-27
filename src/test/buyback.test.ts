/**
 * Offline fixture tests for buyback (percent of Jita buy) and contracts (states, items,
 * valuation, filters, summary, missing scope). Fake ESI, no login.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTRACT_SCOPE, buyback, contractState, contracts } from "../buyback.js";
import { JITA_44_STATION_ID } from "../tools.js";
import { type FakeReply, type FakeRequest, character, fakeContext, isoIn, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const TYPES: Record<string, number> = { Tritanium: 34, Veldspar: 1230, Rifter: 587, "Rifter Blueprint": 999 };
const ANN = character(4001, "Ann Able", [CONTRACT_SCOPE]);
const BEN = character(4002, "Ben Baker", []);
const BOB = 9001;
const CARL = 9002;
const CORP = 98000001;
const NAMES: Record<number, string> = {
  [ANN.id]: ANN.name,
  [BOB]: "Buyer Bob",
  [CARL]: "Carl Courier",
  [CORP]: "Able Mining",
  [JITA_44_STATION_ID]: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
  34: "Tritanium",
  1230: "Veldspar",
  999: "Rifter Blueprint",
};

const order = (type_id: number, price: number, is_buy_order: boolean, location_id = JITA_44_STATION_ID) => ({
  order_id: Math.random(),
  type_id,
  location_id,
  price,
  is_buy_order,
  volume_remain: 1000,
  min_volume: 1,
});
const BOOKS: Record<number, unknown[]> = {
  34: [order(34, 5, false), order(34, 4, true), order(34, 3.5, true), order(34, 9, true, 60000001)],
  1230: [order(1230, 10, false), order(1230, 8, true)],
  587: [order(587, 500_000, false)],
};

const contract = (contract_id: number, extra: object) => ({
  contract_id,
  issuer_id: ANN.id,
  issuer_corporation_id: CORP,
  assignee_id: BOB,
  acceptor_id: 0,
  type: "item_exchange",
  status: "outstanding",
  for_corporation: false,
  availability: "personal",
  date_issued: isoIn(-48),
  date_expired: isoIn(100),
  price: 0,
  volume: 10,
  start_location_id: JITA_44_STATION_ID,
  ...extra,
});
const CONTRACTS = [
  contract(1, { price: 3400 }),
  contract(2, { status: "finished", acceptor_id: BOB, price: 50, date_completed: isoIn(-24) }),
  contract(3, { type: "courier", issuer_id: CARL, assignee_id: ANN.id, reward: 1_000_000, collateral: 5_000_000, end_location_id: 60008494 }),
  contract(4, { status: "rejected", date_issued: isoIn(-40 * 24), date_expired: isoIn(-26 * 24), price: 7 }),
  contract(5, { date_issued: isoIn(-200 * 24), date_expired: isoIn(-1), price: 100 }),
  contract(6, { status: "deleted" }),
];
const item = (type_id: number, quantity: number, extra: object = {}) => ({ record_id: type_id, type_id, quantity, is_included: true, is_singleton: false, ...extra });
const ITEMS: Record<number, unknown[]> = {
  1: [item(34, 1000)],
  2: [item(1230, 10), item(999, 1, { raw_quantity: -2, is_singleton: true })],
  4: [item(34, 1)],
  5: [item(34, 10), item(1230, 5, { is_included: false })],
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/ids") {
    const byLower = new Map(Object.entries(TYPES).map(([n, id]) => [n.toLowerCase(), { id, name: n }]));
    const hits = (req.body as string[]).map((n) => byLower.get(n.toLowerCase())).filter(Boolean);
    return { body: hits.length ? { inventory_types: hits } : {} };
  }
  if (req.path === "/universe/names") return namesReply(NAMES, req);
  if (req.path === "/markets/10000002/orders") return { body: BOOKS[Number(req.query.get("type_id"))] ?? [] };
  let m = /^\/universe\/types\/(\d+)$/.exec(req.path);
  if (m) return { body: { volume: 0.01, packaged_volume: 0.01 } };
  m = /^\/characters\/(\d+)\/contracts$/.exec(req.path);
  if (m) {
    assert.equal(req.auth, `Bearer fake-token-${m[1]}`);
    return { body: CONTRACTS };
  }
  m = /^\/characters\/\d+\/contracts\/(\d+)\/items$/.exec(req.path);
  if (m) return Number(m[1]) === 4 ? { status: 500 } : { body: ITEMS[Number(m[1])] ?? [] };
  return undefined;
}

const setup = (chars = [ANN]) => fakeContext(handler, chars);
type Row = Record<string, any>;
const rowsOf = (r: Awaited<ReturnType<typeof contracts>>, i = 0): Row[] => (r.characters[i] as Row).contracts;

test("buyback: percent of the highest Jita buy order, whole-ISK contract price", async () => {
  const r = await buyback(setup().ctx, "Tritanium 1000\nVeldspar\t10\nRifter\nNo Such Thing", 85);
  assert.equal(r.jita_buy_total, 4080);
  assert.equal(r.contract_price, 3468);
  assert.equal(r.jita_sell_total, 5100);
  assert.deepEqual(r.no_buy_orders, ["Rifter"]);
  assert.deepEqual(r.unresolved, ["No Such Thing"]);
  const trit = r.items.find((i) => i.item === "Tritanium")!;
  assert.deepEqual([trit.jita_buy, trit.jita_buy_total, trit.payout, trit.volume_m3], [4, 4000, 3400, 10]);
  assert.equal(r.items[0].item, "Tritanium", "largest payout first");
  assert.equal(r.items[r.items.length - 1].payout, null);
});

test("buyback: rejects a percent out of range", async () => {
  for (const p of [0, -5, 201, Number.NaN]) await assert.rejects(buyback(setup().ctx, "Tritanium", p), /percent/);
});

test("contractState groups the ESI statuses", () => {
  assert.deepEqual(
    ["outstanding", "in_progress", "finished", "finished_issuer", "finished_contractor", "rejected", "cancelled", "failed"].map(contractState),
    ["open", "open", "finished", "finished", "finished", "failed", "failed", "failed"],
  );
});

test("contracts: open first, old closed ones dropped, items valued at Jita buy", async () => {
  const { ctx, calls, unmatched } = setup();
  const r = await contracts(ctx, { percent: 85 });
  const rows = rowsOf(r);
  assert.deepEqual(rows.map((k) => k.contract_id), [1, 3, 5, 2], "open (newest first), then finished; 4 too old, 6 deleted");
  assert.deepEqual(unmatched, []);

  const [one, courier, old, done] = rows;
  assert.deepEqual([one.role, one.issuer, one.assignee, one.acceptor, one.state], ["issuer", "Ann Able", "Buyer Bob", null, "open"]);
  assert.deepEqual([one.jita_buy_value, one.price_percent_of_jita_buy, one.expected_price, one.difference], [4000, 85, 3400, 0]);
  assert.equal(one.location, NAMES[JITA_44_STATION_ID]);
  assert.match(one.date_issued_local, /\+03:00$/);
  assert.ok(one.hours_left > 99 && !("expired" in one));

  assert.deepEqual([courier.type, courier.role, courier.issuer, courier.reward, courier.collateral], ["courier", "assignee", "Carl Courier", 1_000_000, 5_000_000]);
  assert.ok(!("items" in courier) && !calls.some((c) => c.path.endsWith("/contracts/3/items")), "no item request for a courier");

  assert.equal(old.expired, true);
  assert.equal(old.jita_buy_value, 40, "requested items are not valued");
  assert.deepEqual(old.items[1], { item: "Veldspar", quantity: 5, requested: true });

  assert.deepEqual([done.state, done.acceptor, done.jita_buy_value, done.price_percent_of_jita_buy, done.expected_price, done.difference], ["finished", "Buyer Bob", 80, 62.5, 68, -18]);
  assert.deepEqual(done.not_valued, ["Rifter Blueprint"]);
  assert.equal(done.items[1].blueprint_copy, true);
  assert.match(done.date_completed_local, /\+03:00$/);

  assert.deepEqual(r.summary.issued, {
    open: { count: 2, price_total: 3500, jita_buy_value: 4040 },
    finished: { count: 1, price_total: 50, jita_buy_value: 80 },
    failed: { count: 0, price_total: 0, jita_buy_value: 0 },
  });
  assert.equal(r.summary.received.open.count, 0, "couriers are not in the summary");
});

test("contracts: days, state and counterparty filters; a failing item request stays on its row", async () => {
  const far = await contracts(setup().ctx, { days: 60 });
  const rejected = rowsOf(far).find((k) => k.contract_id === 4)!;
  assert.equal(rejected.state, "failed");
  assert.ok(rejected.items_error && !("items" in rejected));
  assert.equal(far.summary.issued.failed.count, 1);
  assert.ok(!("expected_price" in rowsOf(far)[0]), "no percent, no expected price");

  assert.deepEqual(rowsOf(await contracts(setup().ctx, { state: "finished" })).map((k) => k.contract_id), [2]);
  assert.deepEqual(rowsOf(await contracts(setup().ctx, { counterparty: "bob" })).map((k) => k.contract_id), [1, 5, 2]);
  assert.deepEqual(rowsOf(await contracts(setup().ctx, { counterparty: "CARL" })).map((k) => k.contract_id), [3]);
});

test("contracts: a character without the scope gets an error, the others still answer", async () => {
  const { ctx, calls } = setup([ANN, BEN]);
  const r = await contracts(ctx);
  assert.equal(rowsOf(r).length, 4);
  assert.match((r.characters[1] as Row).error, /esi-contracts\.read_character_contracts\.v1/);
  assert.ok(!calls.some((c) => c.path.startsWith(`/characters/${BEN.id}/`)));
});

test("contracts: a contract issued for the corporation names the corporation", async () => {
  const corpHandler = (req: FakeRequest) =>
    /\/contracts$/.test(req.path) ? { body: [contract(7, { for_corporation: true, price: 1 })] } : handler(req);
  const r = await contracts(fakeContext(corpHandler, [ANN]).ctx);
  const [row] = rowsOf(r);
  assert.deepEqual([row.issuer, row.issued_by, row.for_corporation], ["Able Mining", "Ann Able", true]);
});
