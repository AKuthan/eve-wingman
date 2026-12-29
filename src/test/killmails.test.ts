/**
 * Offline fixture tests for killmails: kills and losses told apart, the fit by slot,
 * the value at Jita prices, filters, missing scope and per-character isolation.
 * Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { KILLMAILS_SCOPE, MAX_KILLMAIL_FETCH, itemLines, killmails, slotOf } from "../killmails.js";
import { JITA_44_STATION_ID } from "../tools.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [...SCOPES];
const EVA = character(8001, "Eva Echo", ALL);
const FIN = character(8002, "Fin Foxtrot", ALL.filter((s) => s !== KILLMAILS_SCOPE));
const GUS = character(8003, "Gus Golf", ALL); // ESI answers 403
const HAL = character(8004, "Hal Hotel", ALL); // 150 killmails

const NOW = Date.parse("2026-12-29T12:00:00Z");
const SYSTEM = 30002537;
const ENEMY = 9201;
const ENEMY_CORP = 98000201;
const ENEMY_ALLIANCE = 99000201;
const OWN_CORP = 98000001;
const T = { venture: 32880, miner: 483, shield: 3841, mlu: 22542, rig: 31788, drone: 2488, ore: 1230, bpc: 999001, relic: 999002, loki: 29990, capsule: 670, implant: 9899, gun: 2961, ammo: 21894, can: 3467 };
const NAMES: Record<number, string> = {
  [EVA.id]: EVA.name,
  [HAL.id]: HAL.name,
  [ENEMY]: "Bad Bart",
  [ENEMY_CORP]: "Bad Corp",
  [ENEMY_ALLIANCE]: "Bad Alliance",
  [OWN_CORP]: "Kazma Test Corp",
  [T.venture]: "Venture",
  [T.miner]: "Miner I",
  [T.shield]: "Medium Shield Extender I",
  [T.mlu]: "Mining Laser Upgrade I",
  [T.rig]: "Small Core Defense Field Extender I",
  [T.drone]: "Warrior I",
  [T.ore]: "Veldspar",
  [T.bpc]: "Venture Blueprint",
  [T.relic]: "Odd Relic",
  [T.loki]: "Loki",
  [T.capsule]: "Capsule",
  [T.implant]: "Ocular Filter - Basic",
  [T.gun]: "200mm AutoCannon II",
  [T.ammo]: "Republic Fleet EMP S",
  [T.can]: "Small Secure Container",
};
/** Lowest Jita sell per type; types left out have no orders at all. */
const PRICES: Record<number, number> = {
  [T.venture]: 1_000_000,
  [T.miner]: 10_000,
  [T.shield]: 50_000,
  [T.mlu]: 30_000,
  [T.rig]: 100_000,
  [T.drone]: 5_000,
  [T.ore]: 10,
  [T.bpc]: 77_000_000, // must not be counted: the item is a copy
  [T.capsule]: 1_000,
  [T.implant]: 9_000_000,
  [T.can]: 20_000,
};

const VENTURE_LOSS = {
  killmail_id: 300,
  killmail_time: "2026-12-28T20:15:00Z",
  solar_system_id: SYSTEM,
  victim: {
    character_id: EVA.id,
    corporation_id: OWN_CORP,
    ship_type_id: T.venture,
    damage_taken: 2500,
    items: [
      { item_type_id: T.miner, flag: 27, quantity_destroyed: 1, singleton: 0 },
      { item_type_id: T.miner, flag: 28, quantity_dropped: 1, singleton: 0 },
      { item_type_id: T.shield, flag: 19, quantity_destroyed: 1, singleton: 0 },
      { item_type_id: T.mlu, flag: 11, quantity_dropped: 1, singleton: 0 },
      { item_type_id: T.rig, flag: 92, quantity_destroyed: 1, singleton: 0 },
      { item_type_id: T.drone, flag: 87, quantity_destroyed: 1, quantity_dropped: 1, singleton: 0 },
      { item_type_id: T.ore, flag: 134, quantity_destroyed: 4000, singleton: 0 },
      { item_type_id: T.bpc, flag: 5, quantity_dropped: 1, singleton: 2 },
      { item_type_id: T.relic, flag: 5, quantity_destroyed: 2, singleton: 0 },
      { item_type_id: T.can, flag: 5, quantity_dropped: 1, singleton: 0, items: [{ item_type_id: T.ore, flag: 0, quantity_dropped: 1000, singleton: 0 }] },
    ],
  },
  attackers: [
    { corporation_id: ENEMY_CORP, alliance_id: ENEMY_ALLIANCE, ship_type_id: T.loki, damage_done: 500, final_blow: false },
    { character_id: ENEMY, corporation_id: ENEMY_CORP, alliance_id: ENEMY_ALLIANCE, ship_type_id: T.loki, damage_done: 2000, final_blow: true },
  ],
};
const POD_LOSS = {
  killmail_id: 301,
  killmail_time: "2026-12-28T20:16:00Z",
  solar_system_id: SYSTEM,
  victim: { character_id: EVA.id, corporation_id: OWN_CORP, ship_type_id: T.capsule, items: [{ item_type_id: T.implant, flag: 89, quantity_destroyed: 1, singleton: 0 }] },
  attackers: [{ character_id: ENEMY, corporation_id: ENEMY_CORP, ship_type_id: T.loki, final_blow: true }],
};
const KILL = {
  killmail_id: 250,
  killmail_time: "2026-12-20T08:00:00Z",
  solar_system_id: SYSTEM,
  victim: { character_id: ENEMY, corporation_id: ENEMY_CORP, alliance_id: ENEMY_ALLIANCE, ship_type_id: T.loki, items: [{ item_type_id: T.gun, flag: 27, quantity_destroyed: 1, singleton: 0 }] },
  attackers: [
    { character_id: EVA.id, corporation_id: OWN_CORP, ship_type_id: T.venture, final_blow: true },
    { character_id: 9999, corporation_id: OWN_CORP, ship_type_id: T.venture, final_blow: false },
  ],
};
const OLD_LOSS = { ...VENTURE_LOSS, killmail_id: 100, killmail_time: "2026-10-01T00:00:00Z" };
const MAILS: Record<number, unknown> = { 300: VENTURE_LOSS, 301: POD_LOSS, 250: KILL, 100: OLD_LOSS };
// 260 has a hash ESI does not know: that one killmail fails.
const EVA_REFS = [100, 250, 260, 300, 301].map((id) => ({ killmail_id: id, killmail_hash: `hash${id}` }));
const halMail = (id: number) => ({ ...KILL, killmail_id: id, killmail_time: "2026-12-28T00:00:00Z", attackers: [{ character_id: HAL.id, corporation_id: OWN_CORP, ship_type_id: T.venture, final_blow: true }] });

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply({ ...NAMES, 9999: "Wing Mate" }, req);
  if (req.path === `/universe/systems/${SYSTEM}`) return { body: { name: "Amamake", security_status: 0.4395, constellation_id: 20000370, stargates: [] } };
  if (req.path === "/universe/constellations/20000370") return { body: { region_id: 10000030 } };
  if (req.path === "/markets/10000002/orders") {
    const type = Number(req.query.get("type_id"));
    const price = PRICES[type];
    return { body: price === undefined ? [] : [{ order_id: type, type_id: type, location_id: JITA_44_STATION_ID, price, is_buy_order: false, volume_remain: 100 }] };
  }
  let m = /^\/characters\/(\d+)\/killmails\/recent$/.exec(req.path);
  if (m) {
    const id = Number(m[1]);
    if (id === GUS.id) return { status: 403, body: { error: "token is not valid for scope(s)" } };
    if (id === HAL.id) return { body: Array.from({ length: 150 }, (_, i) => ({ killmail_id: 1000 + i, killmail_hash: `hash${1000 + i}` })) };
    return { body: EVA_REFS };
  }
  m = /^\/killmails\/(\d+)\/(\w+)$/.exec(req.path);
  if (m) {
    const id = Number(m[1]);
    if (m[2] !== `hash${id}`) return undefined;
    if (id >= 1000) return { body: halMail(id) };
    return MAILS[id] ? { body: MAILS[id] } : { status: 422, body: { error: "Invalid killmail_id and/or killmail_hash" } };
  }
  return undefined;
}

test("slotOf: inventory flags to slot groups", () => {
  assert.deepEqual([11, 18, 19, 26, 27, 34, 92, 99, 125, 132].map(slotOf), ["low", "low", "mid", "mid", "high", "high", "rig", "rig", "subsystem", "subsystem"]);
  assert.deepEqual([87, 158, 163, 89].map(slotOf), ["drone", "drone", "drone", "implant"]);
  assert.deepEqual([5, 134, 155, 0, 10, 35, undefined].map(slotOf), ["cargo", "cargo", "cargo", "cargo", "cargo", "cargo", "cargo"]);
});

test("itemLines: same type and slot summed, containers opened, copies kept apart", () => {
  const lines = itemLines(VENTURE_LOSS.victim.items);
  assert.deepEqual(lines.find((l) => l.type_id === T.miner), { type_id: T.miner, slot: "high", dropped: 1, destroyed: 1, copy: false });
  assert.deepEqual(lines.find((l) => l.type_id === T.ore), { type_id: T.ore, slot: "cargo", dropped: 1000, destroyed: 4000, copy: false });
  assert.equal(lines.find((l) => l.type_id === T.bpc)?.copy, true);
  assert.deepEqual(itemLines(undefined), []);
  assert.deepEqual(itemLines([null, {}, { item_type_id: "x" }] as never), []);
});

test("killmails: kills and losses, fit by slot, value at Jita prices, errors per character", async () => {
  const { ctx, unmatched } = fakeContext(handler, [EVA, FIN, GUS]);
  const r = (await killmails(ctx, { now: NOW })) as any;
  assert.equal(r.timezone, "Europe/Istanbul");
  assert.equal(r.kind, "all");
  const [eva, fin, gus] = r.characters;

  assert.deepEqual(eva.killmails.map((k: any) => [k.killmail_id, k.kind]), [[301, "loss"], [300, "loss"], [250, "kill"]]);
  assert.equal(eva.kills, 1);
  assert.equal(eva.losses, 2);
  assert.equal(eva.killmails_not_loaded, 1);
  assert.equal(eva.older_not_checked, undefined);

  const [pod, venture, kill] = eva.killmails;
  assert.deepEqual(venture, {
    killmail_id: 300,
    kind: "loss",
    time: "2026-12-28T20:15:00Z",
    time_local: "2026-12-28T23:15:00+03:00",
    ship: "Venture",
    system: "Amamake",
    security: 0.4,
    attackers: 2,
    url: "https://zkillboard.com/kill/300/",
    final_blow: { pilot: "Bad Bart", ship: "Loki", group: "Bad Alliance" },
    // hull 1,000,000 + miners 20,000 + extender 50,000 + upgrade 30,000 + rig 100,000 + drones 10,000 + ore 50,000 + can 20,000
    estimated_value: 1_280_000,
    ship_value: 1_000_000,
    // one miner, the upgrade, one drone, the can and the ore in it
    dropped_value: 75_000,
    unpriced: ["Odd Relic"],
    fitted: {
      high: [{ item: "Miner I", quantity: 2, dropped: 1 }],
      mid: [{ item: "Medium Shield Extender I", quantity: 1 }],
      low: [{ item: "Mining Laser Upgrade I", quantity: 1, dropped: 1 }],
      rig: [{ item: "Small Core Defense Field Extender I", quantity: 1 }],
      subsystem: [],
    },
    drones: [{ item: "Warrior I", quantity: 2, dropped: 1 }],
    cargo: [
      { item: "Odd Relic", quantity: 2 },
      { item: "Small Secure Container", quantity: 1, dropped: 1 },
      { item: "Veldspar", quantity: 5000, dropped: 1000 },
      { item: "Venture Blueprint (copy)", quantity: 1, dropped: 1 },
    ],
  });
  assert.equal(pod.ship, "Capsule");
  assert.deepEqual(pod.implants, [{ item: "Ocular Filter - Basic", quantity: 1 }]);
  assert.equal(pod.estimated_value, 9_001_000);
  assert.equal(pod.unpriced, undefined);
  assert.equal(eva.lost_value, 10_281_000);

  assert.deepEqual(kill, {
    killmail_id: 250,
    kind: "kill",
    time: "2026-12-20T08:00:00Z",
    time_local: "2026-12-20T11:00:00+03:00",
    ship: "Loki",
    system: "Amamake",
    security: 0.4,
    attackers: 2,
    url: "https://zkillboard.com/kill/250/",
    victim: "Bad Bart",
    victim_group: "Bad Alliance",
    own_ship: "Venture",
    final_blow: true,
  });

  assert.match(fin.error, /missing the esi-killmails\.read_killmails\.v1 scope/);
  assert.match(fin.error, /eve-wingman login/);
  assert.match(gus.error, /403/);
  // Only the killmail with the unknown hash went unanswered.
  assert.deepEqual(unmatched, []);
});

test("killmails: kind, days and limit", async () => {
  const { ctx, calls } = fakeContext(handler, [EVA]);
  const losses = (await killmails(ctx, { now: NOW, kind: "losses" })) as any;
  assert.deepEqual(losses.characters[0].killmails.map((k: any) => k.killmail_id), [301, 300]);
  const kills = (await killmails(ctx, { now: NOW, kind: "kills" })) as any;
  assert.deepEqual(kills.characters[0].killmails.map((k: any) => k.killmail_id), [250]);
  assert.equal(kills.characters[0].lost_value, 0);
  // No price is asked for a kill.
  assert.ok(!calls.some((c) => c.path.startsWith("/markets/") && c.query.get("type_id") === String(T.gun)));

  const week = (await killmails(ctx, { now: NOW, days: 7 })) as any;
  assert.deepEqual(week.characters[0].killmails.map((k: any) => k.killmail_id), [301, 300]);
  const all = (await killmails(ctx, { now: NOW, days: 90 })) as any;
  assert.deepEqual(all.characters[0].killmails.map((k: any) => k.killmail_id), [301, 300, 250, 100]);
  assert.equal((await killmails(ctx, { now: NOW, days: 9999 }) as any).days, 90);

  const one = (await killmails(ctx, { now: NOW, limit: 1 })) as any;
  assert.deepEqual(one.characters[0].killmails.map((k: any) => k.killmail_id), [301]);
  assert.equal((await killmails(ctx, { now: NOW, limit: 999 }) as any).limit, 50);
});

test("killmails: a character without the scope costs no request", async () => {
  const { ctx, calls } = fakeContext(handler, [FIN]);
  const r = (await killmails(ctx, { now: NOW })) as any;
  assert.match(r.characters[0].error, /missing the esi-killmails\.read_killmails\.v1 scope/);
  assert.deepEqual(calls, []);
});

test("killmails: at most MAX_KILLMAIL_FETCH killmails are fetched, the rest is counted", async () => {
  const { ctx, calls } = fakeContext(handler, [HAL]);
  const r = (await killmails(ctx, { now: NOW, kind: "losses" })) as any;
  const [hal] = r.characters;
  assert.equal(hal.count, 0);
  assert.equal(hal.older_not_checked, 150 - MAX_KILLMAIL_FETCH);
  const fetched = calls.filter((c) => /^\/killmails\/\d+\//.test(c.path)).map((c) => Number(c.path.split("/")[2]));
  assert.equal(fetched.length, MAX_KILLMAIL_FETCH);
  assert.equal(Math.min(...fetched), 1149 - MAX_KILLMAIL_FETCH + 1, "the newest ones");

  // With a limit the walk stops as soon as it is filled.
  const few = fakeContext(handler, [HAL]);
  const top = (await killmails(few.ctx, { now: NOW, limit: 3 })) as any;
  assert.deepEqual(top.characters[0].killmails.map((k: any) => k.killmail_id), [1149, 1148, 1147]);
  assert.equal(top.characters[0].older_not_checked, undefined);
  assert.equal(few.calls.filter((c) => /^\/killmails\/\d+\//.test(c.path)).length, 20);
});
