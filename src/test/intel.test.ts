/**
 * Offline fixture tests for pilot_intel and system_threat: name lookup, zKillboard
 * totals, where / what / with whom a pilot kills, bare killmails filled in from ESI,
 * NPC-only kills kept out of the player counts, dead-end detection and routes, and
 * route_threat's per-system kills, summary, avoid list and lookup budget.
 * Fake ESI and fake zKillboard, no network.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { displaySecurity, pilotIntel, routeThreat, scanOrder, securityBand, systemThreat, topCounts } from "../intel.js";
import { type FakeReply, type FakeRequest, fakeContext, isoIn, namesReply } from "./fake.js";

const PILOT = 9001;
const WINGMATE = 9002;
const VICTIM = 9003;
const HUNTERS_CORP = 98000001;
const HUNTERS = 99000001;
const FRIENDS = 99000002;
const MINERS = 99000003;
const USSAD = 30002987;
const IBASH = 30002986;
const AMOD = 30003000;
const NULL_SYS = 30004000;
const GATE_U_I = 50001;
const DEVOID = 10000036;
const DOMAIN = 10000043;
const PROVIDENCE = 10000047;
const TALOS = 4308;
const RETRIEVER = 17478;
const PROCURER = 17480;
const CAPSULE = 670;

const NAMES: Record<number, string> = {
  [HUNTERS_CORP]: "Hunters Corp",
  [HUNTERS]: "Hunters Alliance",
  [FRIENDS]: "Friends Alliance",
  [MINERS]: "Miners Alliance",
  [DEVOID]: "Devoid",
  [DOMAIN]: "Domain",
  [PROVIDENCE]: "Providence",
  [TALOS]: "Talos",
  [RETRIEVER]: "Retriever",
  [PROCURER]: "Procurer",
  [CAPSULE]: "Capsule",
};

const SYSTEMS: Record<number, { name: string; sec: number; region: number; gates: number[] }> = {
  [USSAD]: { name: "Ussad", sec: 0.16, region: DEVOID, gates: [GATE_U_I] },
  [IBASH]: { name: "Ibash", sec: 0.2, region: DEVOID, gates: [] },
  [AMOD]: { name: "Amod", sec: 0.31, region: DOMAIN, gates: [] },
  [NULL_SYS]: { name: "XHQ-7V", sec: -0.2, region: PROVIDENCE, gates: [] },
};

const pilot = (ship = TALOS) => ({ character_id: PILOT, corporation_id: HUNTERS_CORP, alliance_id: HUNTERS, ship_type_id: ship });
const mate = { character_id: WINGMATE, corporation_id: 98000002, alliance_id: FRIENDS, ship_type_id: TALOS };
const miner = (ship: number) => ({ character_id: VICTIM, corporation_id: 98000003, alliance_id: MINERS, ship_type_id: ship });
const npc = { faction_id: 500011, ship_type_id: 1 };

/** Full killmails as zKillboard now returns them, plus one bare one (id + hash) to fill in from ESI. */
const KILLS = [
  { killmail_id: 1, killmail_time: isoIn(-2), solar_system_id: USSAD, victim: miner(RETRIEVER), attackers: [pilot(), mate], zkb: { hash: "h1", totalValue: 30e6 } },
  { killmail_id: 2, killmail_time: isoIn(-30), solar_system_id: USSAD, victim: miner(CAPSULE), attackers: [pilot()], zkb: { hash: "h2", totalValue: 10_000, solo: true } },
  { killmail_id: 3, zkb: { hash: "h3", totalValue: 50e6 } },
  { killmail_id: 4, killmail_time: isoIn(-24 * 40), solar_system_id: NULL_SYS, victim: miner(PROCURER), attackers: [pilot(), mate, mate], zkb: { hash: "h4", totalValue: 60e6 } },
];
const ESI_KM3 = { killmail_id: 3, killmail_time: isoIn(-24 * 3), solar_system_id: AMOD, victim: miner(PROCURER), attackers: [pilot(), mate] };
const LOSSES = [
  { killmail_id: 10, killmail_time: isoIn(-5), solar_system_id: AMOD, victim: pilot(), attackers: [miner(PROCURER), { ...miner(PROCURER), character_id: 9004 }], zkb: { hash: "h10" } },
];
/** In Ussad: two player kills and one NPC-only kill. */
const USSAD_KILLS = [
  KILLS[0],
  { killmail_id: 20, killmail_time: isoIn(-1), solar_system_id: USSAD, victim: miner(RETRIEVER), attackers: [npc], zkb: { hash: "h20", npc: true, totalValue: 20e6 } },
  KILLS[1],
];

/** In Ibash: an internal Hunters fight, Hunters killing an outsider, a Hunters loss, an outside kill, a joint kill. */
const hunter2 = { character_id: 9005, corporation_id: HUNTERS_CORP, alliance_id: HUNTERS, ship_type_id: TALOS };
const km = (id: number, hoursAgo: number, victim: object, attackers: object[]) => ({
  killmail_id: id, killmail_time: isoIn(-hoursAgo), solar_system_id: IBASH, victim, attackers, zkb: { hash: `h${id}`, totalValue: 1e6 },
});
const IBASH_KILLS = [
  km(31, 1, pilot(), [hunter2]),
  km(32, 2, miner(RETRIEVER), [pilot()]),
  km(33, 3, pilot(), [miner(PROCURER)]),
  km(34, 4, miner(PROCURER), [mate]),
  km(35, 5, miner(CAPSULE), [pilot(), mate]),
];

function esi(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path === "/universe/ids" && req.method === "POST") {
    const n = (req.body as string[])[0].toLowerCase();
    if (n === "pilot one") return { body: { characters: [{ id: PILOT, name: "Pilot One" }] } };
    if (n === "hunters alliance") return { body: { alliances: [{ id: HUNTERS, name: "Hunters Alliance" }] } };
    const sys = Object.entries(SYSTEMS).find(([, s]) => s.name.toLowerCase() === n);
    if (sys) return { body: { systems: [{ id: Number(sys[0]), name: sys[1].name }] } };
    return { body: {} };
  }
  if (req.path === `/characters/${PILOT}`) {
    return { body: { corporation_id: HUNTERS_CORP, alliance_id: HUNTERS, birthday: "2019-04-19T13:42:38Z", security_status: -0.04 } };
  }
  if (req.path === `/alliances/${HUNTERS}`) return { body: { ticker: "HUNT", date_founded: "2020-01-01T00:00:00Z" } };
  let m = /^\/universe\/systems\/(\d+)$/.exec(req.path);
  if (m && SYSTEMS[+m[1]]) {
    const s = SYSTEMS[+m[1]];
    return { body: { name: s.name, security_status: s.sec, constellation_id: s.region + 1, stargates: s.gates } };
  }
  m = /^\/universe\/constellations\/(\d+)$/.exec(req.path);
  if (m) return { body: { region_id: +m[1] - 1 } };
  if (req.path === `/universe/stargates/${GATE_U_I}`) return { body: { destination: { system_id: IBASH } } };
  if (req.path === "/killmails/3/h3") return { body: ESI_KM3 };
  if (req.path === "/universe/system_kills") return { body: [{ system_id: USSAD, ship_kills: 1, pod_kills: 0, npc_kills: 3 }] };
  if (req.path === "/universe/system_jumps") return { body: [{ system_id: USSAD, ship_jumps: 7 }] };
  if (req.path === `/route/${USSAD}/${AMOD}` && req.query.get("flag") === "shortest") return { body: [USSAD, IBASH, 1, 2, AMOD] };
  if (req.path === `/route/${AMOD}/${NULL_SYS}`) {
    if (req.query.get("avoid") === String(IBASH)) return undefined;
    if (req.query.get("flag") === "shortest") return { body: [AMOD, IBASH, USSAD, NULL_SYS] };
    if (req.query.get("flag") === "secure") return { body: [AMOD, 1, 2, IBASH, USSAD, NULL_SYS] };
  }
  return undefined;
}

function zkb(path: string): unknown {
  switch (path) {
    case `/stats/characterID/${PILOT}/`:
      return { shipsDestroyed: 3947, shipsLost: 505, iskDestroyed: 1.03e12, iskLost: 1.2e11, soloKills: 627, dangerRatio: 87, gangRatio: 85 };
    case `/kills/characterID/${PILOT}/`:
      return KILLS;
    case `/losses/characterID/${PILOT}/`:
      return LOSSES;
    case `/stats/allianceID/${HUNTERS}/`:
      return null;
    case `/kills/allianceID/${HUNTERS}/`:
    case `/losses/allianceID/${HUNTERS}/`:
      return [];
    case `/kills/solarSystemID/${USSAD}/`:
      return USSAD_KILLS;
    case `/kills/solarSystemID/${IBASH}/`:
      return IBASH_KILLS;
    case `/kills/solarSystemID/${IBASH}/pastSeconds/86400/`:
      return IBASH_KILLS;
    case `/kills/solarSystemID/${USSAD}/pastSeconds/86400/`:
      return USSAD_KILLS;
    case `/kills/solarSystemID/${AMOD}/pastSeconds/86400/`:
      return [];
  }
  return undefined;
}

test("displaySecurity / securityBand follow the in-game rounding", () => {
  assert.deepEqual([0.46, 0.44, 0.04, 0, -0.2, 0.16].map(displaySecurity), [0.5, 0.4, 0.1, 0, -0.2, 0.2]);
  assert.deepEqual([0.46, 0.44, 0.04, 0, -0.2].map(securityBand), ["high", "low", "low", "null", "null"]);
  assert.deepEqual(topCounts([1, 2, 2, undefined, 3, 2, 1], 2), [[2, 3], [1, 2]]);
});

test("pilot_intel: totals, hunting area, ships, wingmen, losses; bare killmail filled in from ESI", async () => {
  const { ctx, unmatched, zkbCalls } = fakeContext(esi, [], zkb);
  const r = await pilotIntel(ctx, "pilot one");
  assert.deepEqual(unmatched, []);
  assert.equal(r.kind, "character");
  assert.equal(r.name, "Pilot One");
  assert.equal(r.zkillboard_url, `https://zkillboard.com/character/${PILOT}/`);
  assert.equal(r.profile.corporation, "Hunters Corp");
  assert.equal(r.profile.alliance, "Hunters Alliance");
  assert.equal((r.profile as any).security_status, -0);
  assert.deepEqual(r.totals, {
    ships_destroyed: 3947, ships_lost: 505, isk_destroyed: 1.03e12, isk_lost: 1.2e11, solo_kills: 627, danger_ratio: 87, gang_ratio: 85,
  });

  const k = r.kills;
  assert.equal(k.count, 4);
  assert.equal(k.skipped, 0);
  assert.deepEqual(k.security_bands, { high: 0, low: 3, null: 1 });
  assert.deepEqual(k.top_regions, [{ region: "Devoid", count: 2 }, { region: "Domain", count: 1 }, { region: "Providence", count: 1 }]);
  assert.deepEqual(k.top_systems[0], { system: "Ussad", security: 0.2, region: "Devoid", count: 2 });
  assert.equal(k.median_attackers, 2);
  assert.equal(k.solo, 1);
  assert.deepEqual(k.victim_ships, [{ ship: "Procurer", count: 2 }, { ship: "Retriever", count: 1 }, { ship: "Capsule", count: 1 }]);
  assert.deepEqual(k.victim_groups, [{ group: "Miners Alliance", count: 4 }]);
  assert.deepEqual((k as any).ships_used, [{ ship: "Talos", count: 4 }]);
  // Counted once per killmail even with two Friends pilots on kill 4.
  assert.deepEqual(k.flies_with, [{ group: "Friends Alliance", count: 3 }]);
  // Newest first; the ESI-filled kill (3 days ago) sorts between 30 h and 40 days.
  assert.deepEqual(k.recent.map((x) => x.url.match(/kill\/(\d+)/)![1]), ["1", "2", "3", "4"]);
  assert.equal(k.recent[2].system, "Amod");
  assert.equal((k.recent[0] as any).ship_used, "Talos");
  assert.equal(k.recent[0].value, 30e6);
  assert.equal(Date.parse(k.newest_local!), Date.parse(k.newest!));

  assert.equal(r.losses.count, 1);
  assert.deepEqual(r.losses.ships_lost, [{ ship: "Talos", count: 1 }]);
  assert.deepEqual(r.losses.killed_by, [{ group: "Miners Alliance", count: 1 }]);
  assert.deepEqual(r.losses.top_systems, [{ system: "Amod", security: 0.3, region: "Domain", count: 1 }]);
  assert.deepEqual([...zkbCalls].sort(), [`/kills/characterID/${PILOT}/`, `/losses/characterID/${PILOT}/`, `/stats/characterID/${PILOT}/`]);
});

test("pilot_intel: alliance with no zKillboard data; unknown names fail clearly", async () => {
  const { ctx } = fakeContext(esi, [], zkb);
  const r = await pilotIntel(ctx, "Hunters Alliance");
  assert.equal(r.kind, "alliance");
  assert.equal(r.totals, null);
  assert.equal(r.kills.count, 0);
  assert.equal(r.kills.newest, null);
  assert.equal((r.profile as any).ticker, "HUNT");
  assert.equal((r.kills as any).ships_used, undefined);
  await assert.rejects(pilotIntel(ctx, "Nobody Here"), /No character, corporation or alliance named "Nobody Here"/);
  await assert.rejects(pilotIntel(ctx, "Pilot One", "alliance"), /No alliance named/);
});

test("system_threat: dead end, last hour, player vs NPC kills, attacker groups, routes", async () => {
  const { ctx, unmatched } = fakeContext(esi, [], zkb);
  const r = await systemThreat(ctx, "USSAD", ["Amod", "Nowhere"]);
  assert.deepEqual(unmatched, []);
  assert.equal(r.system, "Ussad");
  assert.equal(r.security, 0.2);
  assert.equal(r.band, "low");
  assert.equal(r.region, "Devoid");
  assert.deepEqual(r.gates, [{ system: "Ibash", security: 0.2 }]);
  assert.equal(r.dead_end, true);
  assert.deepEqual(r.last_hour, { ship_kills: 1, pod_kills: 0, npc_kills: 3, ship_jumps: 7 });

  const k = r.kills;
  assert.equal(k.fetched, 3);
  assert.equal(k.player_kills_24h, 1);
  assert.equal(k.player_kills_7d, 2);
  assert.equal(k.player_kills_30d, 2);
  assert.equal(k.killed_by_npcs_30d, 1);
  assert.deepEqual(k.top_attacker_groups_30d, [{ group: "Hunters Alliance", count: 2 }, { group: "Friends Alliance", count: 1 }]);
  assert.deepEqual(k.victim_ships_30d, [{ ship: "Retriever", count: 1 }, { ship: "Capsule", count: 1 }]);
  assert.equal(k.recent[0].by_npcs, true);
  assert.deepEqual(k.recent[0].attacker_groups, []);
  assert.deepEqual(k.recent[1].attacker_groups, [{ group: "Hunters Alliance", pilots: 1 }, { group: "Friends Alliance", pilots: 1 }]);

  assert.deepEqual(r.routes, [{ to: "Amod", jumps: 4 }, { to: "Nowhere", error: "unknown system (the name must be exact)" }]);
  await assert.rejects(systemThreat(ctx, "Nowhere"), /No solar system named "Nowhere"/);
});

test("system_threat: internal kills are left out of the player counts", async () => {
  const { ctx } = fakeContext(esi, [], zkb);
  const k = (await systemThreat(ctx, "Ibash")).kills;
  assert.equal(k.player_kills_30d, 4);
  assert.equal(k.internal_kills_30d, 1);
  assert.equal((k as any).my_group, undefined);
  assert.deepEqual(k.top_attacker_groups_30d, [
    { group: "Hunters Alliance", count: 2 },
    { group: "Friends Alliance", count: 2 },
    { group: "Miners Alliance", count: 1 },
  ]);
  assert.deepEqual(k.recent.map((x) => x.internal), [true, false, false, false, false]);
});

test("system_threat: my_group shows only who threatens the group, and its losses", async () => {
  const { ctx } = fakeContext(esi, [], zkb);
  const k = (await systemThreat(ctx, "Ibash", [], "hunters alliance")).kills as any;
  assert.equal(k.my_group, "Hunters Alliance");
  assert.equal(k.player_kills_30d, 4);
  assert.equal(k.internal_kills_30d, 1);
  assert.equal(k.by_my_group_30d, 2);
  assert.equal(k.my_losses_30d, 1);
  assert.deepEqual(k.my_losses_by_30d, [{ group: "Miners Alliance", count: 1 }]);
  // Left: the Hunters loss to Miners and the Friends kill on a miner.
  assert.deepEqual(k.top_attacker_groups_30d, [{ group: "Miners Alliance", count: 1 }, { group: "Friends Alliance", count: 1 }]);
  assert.deepEqual(k.victim_groups_30d, [{ group: "Hunters Alliance", count: 1 }, { group: "Miners Alliance", count: 1 }]);
  assert.deepEqual(
    k.recent.map((x: any) => [x.by_my_group, x.my_loss]),
    [[false, true], [true, false], [false, true], [false, false], [true, false]],
  );
  await assert.rejects(systemThreat(ctx, "Ibash", [], "Nobody Here"), /No corporation or alliance named "Nobody Here"/);
});

test("scanOrder: null-sec, then low-sec, then the busiest high-sec, within the budget", () => {
  const rows = [
    { band: "high" as const, lastHourKills: 0 },
    { band: "high" as const, lastHourKills: 5 },
    { band: "low" as const, lastHourKills: 0 },
    { band: "null" as const, lastHourKills: 0 },
    { band: "high" as const, lastHourKills: 0 },
  ];
  assert.deepEqual([...scanOrder(rows, 3)], [3, 2, 1]);
  assert.deepEqual([...scanOrder(rows, 4)], [3, 2, 1, 0]);
  assert.equal(scanOrder(rows).size, 5);
});

test("route_threat: route, per-system kills in the window, summary, other routes", async () => {
  const { ctx, zkbCalls } = fakeContext(esi, [], zkb);
  const r = await routeThreat(ctx, "amod", "xhq-7v");
  assert.equal(r.from, "Amod");
  assert.equal(r.to, "XHQ-7V");
  assert.equal(r.jumps, 3);
  assert.equal(r.hours, 24);
  assert.deepEqual(r.other_routes, [{ prefer: "secure", jumps: 5 }, { prefer: "insecure", jumps: null }]);
  assert.deepEqual(r.systems.map((s) => [s.jump, s.system, s.band]), [[0, "Amod", "low"], [1, "Ibash", "low"], [2, "Ussad", "low"], [3, "XHQ-7V", "null"]]);
  assert.equal(zkbCalls.length, 4);

  const [amod, ibash, ussad, xhq] = r.systems;
  assert.deepEqual(amod.kills, { player_kills: 0 });
  // The internal Hunters fight is left out; the capsule counts as a pod.
  assert.equal(ibash.kills!.player_kills, 4);
  assert.equal(ibash.kills!.pods, 1);
  assert.equal(ibash.kills!.value, 4e6);
  assert.deepEqual(ibash.kills!.top_attacker_groups, [
    { group: "Hunters Alliance", count: 2 },
    { group: "Friends Alliance", count: 2 },
    { group: "Miners Alliance", count: 1 },
  ]);
  // In Ussad the NPC kill and the 30-hour-old kill are outside the count.
  assert.equal(ussad.kills!.player_kills, 1);
  assert.deepEqual(ussad.last_hour, { ship_kills: 1, pod_kills: 0, ship_jumps: 7 });
  assert.equal(Date.parse(ussad.kills!.newest_local!), Date.parse(ussad.kills!.newest!));
  // zKillboard answered 404 for the last system: not checked, not "no kills".
  assert.equal(xhq.kills, null);

  assert.deepEqual(r.summary, {
    security_bands: { high: 0, low: 3, null: 1 },
    lowest_security: { system: "XHQ-7V", security: -0.2 },
    first_low_or_null: { jump: 0, system: "Amod", security: 0.3 },
    last_hour_kills: 1,
    player_kills: 5,
    systems_checked: 3,
    systems_not_checked: 1,
    hot_systems: [
      { jump: 1, system: "Ibash", security: 0.2, player_kills: 4 },
      { jump: 2, system: "Ussad", security: 0.2, player_kills: 1 },
    ],
    top_attacker_groups: [
      { group: "Hunters Alliance", count: 3 },
      { group: "Friends Alliance", count: 3 },
      { group: "Miners Alliance", count: 1 },
    ],
  });
});

test("route_threat: my_group, avoid and bad input", async () => {
  const { ctx } = fakeContext(esi, [], zkb);
  const r = await routeThreat(ctx, "Amod", "XHQ-7V", { myGroup: "Hunters Alliance" });
  assert.equal(r.my_group, "Hunters Alliance");
  const [, ibash, ussad] = r.systems as any[];
  // Left in Ibash: the Hunters loss to Miners and the Friends kill on a miner.
  assert.equal(ibash.kills.player_kills, 2);
  assert.equal(ibash.kills.my_losses, 1);
  assert.deepEqual(ibash.kills.top_attacker_groups, [{ group: "Miners Alliance", count: 1 }, { group: "Friends Alliance", count: 1 }]);
  assert.deepEqual(ussad.kills, { player_kills: 0 });
  assert.equal(r.summary.player_kills, 2);

  await assert.rejects(routeThreat(ctx, "Amod", "XHQ-7V", { avoid: ["Ibash"] }), /No shortest stargate route from Amod to XHQ-7V with those systems avoided/);
  await assert.rejects(routeThreat(ctx, "Amod", "XHQ-7V", { avoid: ["Nowhere"] }), /No solar system named "Nowhere"/);
  await assert.rejects(routeThreat(ctx, "Amod", "amod"), /both the start and the destination/);
});
