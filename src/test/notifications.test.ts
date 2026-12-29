/**
 * Offline fixture tests for notifications: the YAML-like text reader, FILETIME values,
 * type classification, grouping (attention first, once per event), filters, missing
 * scope and per-character isolation. Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { MAX_PLAYER_TEXT, NOTIFICATIONS_SCOPE, classify, filetimeToIso, notifications, parseNotificationText } from "../notifications.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [...SCOPES];
const AVA = character(7001, "Ava Alpha", ALL);
const BOB = character(7002, "Bob Bravo", ALL); // same corporation as Ava: gets the same structure alert
const CAL = character(7003, "Cal Charlie", ALL.filter((s) => s !== NOTIFICATIONS_SCOPE));
const DEE = character(7004, "Dee Delta", ALL); // ESI answers 403

const NOW = Date.parse("2026-12-29T12:00:00Z");
const SYSTEM = 30002537;
const ASTRAHUS = 35832;
const POCO = 2233;
const ATTACKER = 9101;
const ATTACKER_CORP = 98000101;
const ATTACKER_ALLIANCE = 99000101;
const OWN_CORP = 98000001;
const APPLICANT = 9102;
const STRUCTURE = 1030000000001;
const PLANET = 40161465;
const MOON = 40161470;
const NAMES: Record<number, string> = {
  [SYSTEM]: "Amamake",
  [ASTRAHUS]: "Astrahus",
  [POCO]: "Customs Office",
  [ATTACKER]: "Bad Bart",
  [ATTACKER_CORP]: "Bad Corp",
  [ATTACKER_ALLIANCE]: "Bad Alliance",
  [OWN_CORP]: "Kazma Test Corp",
  [APPLICANT]: "New Nick",
  1000125: "CONCORD",
};

/** 2026-12-30T18:00:00Z as a FILETIME. */
const FT = (iso: string) => Date.parse(iso) * 10_000 + 116_444_736_000_000_000;

const UNDER_ATTACK = `allianceID: ${ATTACKER_ALLIANCE}
allianceLinkData:
- showInfo
- 16159
- ${ATTACKER_ALLIANCE}
allianceName: Bad Alliance
armorPercentage: 100.0
charID: ${ATTACKER}
corpLinkData:
- showInfo
- 2
- ${ATTACKER_CORP}
corpName: Bad Corp
hullPercentage: 100.0
shieldPercentage: 61.234
solarsystemID: ${SYSTEM}
structureID: &id001 ${STRUCTURE}
structureShowInfoData:
- showInfo
- ${ASTRAHUS}
- *id001
structureTypeID: ${ASTRAHUS}
`;

const AVA_NOTES = [
  { notification_id: 105, type: "StructureUnderAttack", sender_id: OWN_CORP, sender_type: "corporation", timestamp: "2026-12-29T10:00:00Z", text: UNDER_ATTACK },
  {
    notification_id: 104,
    type: "WarDeclared",
    sender_id: 1000125,
    sender_type: "corporation",
    timestamp: "2026-12-29T09:00:00Z",
    text: `againstID: ${OWN_CORP}\ncost: 100000000\ndeclaredByID: ${ATTACKER_CORP}\ndelayHours: 24\nhostileState: false\ntimeStarted: ${FT("2026-12-30T09:00:00Z")}\nwarHQ: <b>Somewhere</b>\n`,
  },
  {
    notification_id: 103,
    type: "OrbitalReinforced",
    sender_id: OWN_CORP,
    sender_type: "corporation",
    timestamp: "2026-12-28T20:00:00Z",
    text: `aggressorAllianceID: ${ATTACKER_ALLIANCE}\naggressorCorpID: ${ATTACKER_CORP}\naggressorID: ${ATTACKER}\nplanetID: ${PLANET}\nplanetTypeID: 2016\nreinforceExitTime: ${FT("2026-12-30T18:00:00Z")}\nsolarSystemID: ${SYSTEM}\ntypeID: ${POCO}\n`,
  },
  {
    notification_id: 102,
    type: "CorpAppNewMsg",
    sender_id: APPLICANT,
    sender_type: "character",
    timestamp: "2026-12-28T12:00:00Z",
    text: `applicationText: 'Hi <b>there</b>, it''s me. ${"x".repeat(MAX_PLAYER_TEXT)}'\ncharID: ${APPLICANT}\ncorpID: ${OWN_CORP}\n`,
  },
  {
    notification_id: 101,
    type: "MoonminingExtractionStarted",
    sender_id: OWN_CORP,
    sender_type: "corporation",
    timestamp: "2026-12-27T12:00:00Z",
    text: `autoTime: ${FT("2027-01-03T15:00:00Z")}\nmoonID: ${MOON}\noreVolumeByType:\n  45490: 1000.5\n  45491: 2000.0\nreadyTime: ${FT("2027-01-03T12:00:00Z")}\nsolarSystemID: ${SYSTEM}\nstartedBy: ${ATTACKER}\nstructureID: ${STRUCTURE}\nstructureName: Amamake - Drill\nstructureTypeID: 35835\n`,
  },
  // Not worth attention.
  { notification_id: 100, type: "InsurancePayoutMsg", sender_id: 1000125, sender_type: "corporation", timestamp: "2026-12-27T08:00:00Z", text: "amount: 1000.0\nitemID: 1\npayout: 1\n" },
  // A type ESI may add tomorrow, with a text that is not YAML at all.
  { notification_id: 99, type: "BrandNewThingV3", sender_id: 0, sender_type: "other", timestamp: "2026-12-26T08:00:00Z", text: "{{{ not: [yaml\n\t- ::: \n" },
  { notification_id: 98, type: "StructureFuelAlert", sender_id: OWN_CORP, sender_type: "corporation", timestamp: "2026-12-26T07:00:00Z" }, // no text
  // Older than the default window.
  { notification_id: 90, type: "StructureDestroyed", sender_id: OWN_CORP, sender_type: "corporation", timestamp: "2026-12-01T00:00:00Z", text: "" },
];
const BOB_NOTES = [
  { notification_id: 205, type: "StructureUnderAttack", sender_id: OWN_CORP, sender_type: "corporation", timestamp: "2026-12-29T10:00:00Z", text: UNDER_ATTACK },
  { notification_id: 204, type: "KillReportVictim", sender_id: 1000125, sender_type: "corporation", timestamp: "2026-12-29T11:00:00Z", text: "killMailHash: abc\nkillMailID: 1\nvictimShipTypeID: 587\n" },
];

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path === `/universe/planets/${PLANET}`) return { body: { name: "Amamake II", system_id: SYSTEM } };
  if (req.path === `/universe/moons/${MOON}`) return { body: { name: "Amamake II - Moon 1" } };
  if (req.path === `/universe/structures/${STRUCTURE}`) return { body: { name: "Amamake - Home", solar_system_id: SYSTEM } };
  const m = /^\/characters\/(\d+)\/notifications$/.exec(req.path);
  if (!m) return undefined;
  const id = Number(m[1]);
  if (id === DEE.id) return { status: 403, body: { error: "token is not valid for scope(s)" } };
  return { body: id === BOB.id ? BOB_NOTES : AVA_NOTES };
}

test("parseNotificationText: scalars, quotes, anchors and aliases, lists; nested values are skipped", () => {
  const p = parseNotificationText(UNDER_ATTACK);
  assert.equal(p.structureID, STRUCTURE);
  assert.equal(p.shieldPercentage, 61.234);
  assert.equal(p.corpName, "Bad Corp");
  assert.deepEqual(p.structureShowInfoData, ["showInfo", ASTRAHUS, STRUCTURE]);

  assert.deepEqual(
    parseNotificationText("a: 'it''s'\nb: \"q\\\"x\"\nc: null\nd: true\ne: -1.5e3\nf:\ng: []\nh:\n  x: 1\n  y: 2\ni: text: with colon\nj:\n- - 1\n  - 2\n- 3\nk: ~\n"),
    { a: "it's", b: 'q"x', c: null, d: true, e: -1500, f: null, g: [], h: null, i: "text: with colon", j: [3], k: null },
  );
});

test("parseNotificationText: never throws on something that is not YAML", () => {
  for (const bad of [undefined, null, "", "\u0000\u0001", "{{{ not: [yaml\n\t- ::: \n", "- a\n- b\n", ":::", "key\n", "x: *missing\n"] as (string | undefined | null)[]) {
    assert.doesNotThrow(() => parseNotificationText(bad), String(bad));
  }
  assert.deepEqual(parseNotificationText("- a\n- b\n"), {});
  assert.deepEqual(parseNotificationText("x: *missing\n"), { x: null });
  assert.deepEqual(parseNotificationText(42 as unknown as string), {});
});

test("filetimeToIso: FILETIME ticks to ISO, anything else is null", () => {
  assert.equal(filetimeToIso(FT("2026-12-30T18:00:00Z")), "2026-12-30T18:00:00Z");
  assert.equal(filetimeToIso(116_444_736_000_000_000 + 10_000_000), "1970-01-01T00:00:01Z");
  for (const v of [0, -5, 1234, "133800000000000000", null, undefined, NaN, Infinity]) assert.equal(filetimeToIso(v), null, String(v));
});

test("classify: category and level per type, unknown types stay readable", () => {
  const cases: [string, string, string][] = [
    ["StructureUnderAttack", "structure", "critical"],
    ["StructureLostShields", "structure", "critical"],
    ["StructureFuelAlert", "structure", "attention"],
    ["StructureOnline", "structure", "info"],
    ["TowerAlertMsg", "structure", "critical"],
    ["SkyhookUnderAttack", "structure", "critical"],
    ["StructurePaintPurchased", "structure", "info"], // not in the table: category from the prefix
    ["OrbitalAttacked", "customs_office", "critical"],
    ["OrbitalReinforced", "customs_office", "critical"],
    ["WarDeclared", "war", "critical"],
    ["CorpWarDeclaredV2", "war", "critical"],
    ["WarAdopted ", "war", "critical"], // ESI's own trailing space
    ["WarRetracted", "war", "info"],
    ["MutualWarExpired", "war", "info"],
    ["AllyContractCancelled", "war", "info"],
    ["FacWarLPPayoutKill", "other", "info"],
    ["FWCorpJoinMsg", "other", "info"],
    ["CorpAppNewMsg", "corporation", "attention"],
    ["CorpNewCEOMsg", "corporation", "attention"],
    ["CharLeftCorpMsg", "corporation", "attention"],
    ["CorpTaxChangeMsg", "corporation", "info"],
    ["CorporationGoalCreated", "corporation", "info"],
    ["SovStructureReinforced", "sovereignty", "critical"],
    ["EntosisCaptureStarted", "sovereignty", "critical"],
    ["SovStationEnteredFreeport", "sovereignty", "info"],
    ["MoonminingExtractionFinished", "moon", "attention"],
    ["MoonminingAutomaticFracture", "moon", "attention"],
    ["InsurancePayoutMsg", "other", "info"],
    ["AllianceCapitalChanged", "other", "info"],
    ["BrandNewThingV3", "other", "info"],
    ["constructor", "other", "info"],
    ["", "other", "info"],
  ];
  for (const [type, category, level] of cases) {
    const c = classify(type);
    assert.deepEqual([c.category, c.level], [category, level], type);
    assert.ok(c.title.length > 0, type);
  }
  assert.equal(classify("StructureUnderAttack").title, "Structure under attack");
  assert.equal(classify("InsurancePayoutMsg").title, "Insurance payout");
  assert.equal(classify("BrandNewThingV3").title, "Brand new thing");
  assert.equal(classify("BountyESSTaken").title, "Bounty ESS taken");
  assert.equal(classify("CloneRevokedMsg2").title, "Clone revoked");
});

test("notifications: attention first and once per event, details parsed, the rest per character", async () => {
  const { ctx, unmatched } = fakeContext(handler, [AVA, BOB, CAL, DEE]);
  const r = (await notifications(ctx, { now: NOW })) as any;
  assert.deepEqual(unmatched, []);
  assert.equal(r.timezone, "Europe/Istanbul");
  assert.equal(r.days, 7);

  // Newest first; the structure alert both characters received is listed once.
  assert.deepEqual(
    r.attention.map((n: any) => [n.type, n.level, n.characters]),
    [
      ["StructureUnderAttack", "critical", ["Ava Alpha", "Bob Bravo"]],
      ["WarDeclared", "critical", ["Ava Alpha"]],
      ["OrbitalReinforced", "critical", ["Ava Alpha"]],
      ["CorpAppNewMsg", "attention", ["Ava Alpha"]],
      ["MoonminingExtractionStarted", "attention", ["Ava Alpha"]],
      ["StructureFuelAlert", "attention", ["Ava Alpha"]],
    ],
  );
  assert.equal(r.attention_count, 6);

  const [attack, war, poco, app, moon, fuel] = r.attention;
  assert.deepEqual(attack, {
    type: "StructureUnderAttack",
    title: "Structure under attack",
    category: "structure",
    level: "critical",
    timestamp: "2026-12-29T10:00:00Z",
    timestamp_local: "2026-12-29T13:00:00+03:00",
    sender: "Kazma Test Corp",
    details: {
      system: "Amamake",
      structure: "Amamake - Home",
      structure_type: "Astrahus",
      pilot: "Bad Bart",
      corporation: "Bad Corp",
      alliance: "Bad Alliance",
      shield_percent: 61.2,
      armor_percent: 100,
      hull_percent: 100,
    },
    characters: ["Ava Alpha", "Bob Bravo"],
  });
  assert.deepEqual(war.details, {
    against: "Kazma Test Corp",
    declared_by: "Bad Corp",
    delay_hours: 24,
    start_time: "2026-12-30T09:00:00Z",
    start_time_local: "2026-12-30T12:00:00+03:00",
  });
  assert.equal(war.sender, "CONCORD");
  assert.deepEqual(poco.details, {
    system: "Amamake",
    type: "Customs Office",
    planet: "Amamake II",
    aggressor: "Bad Bart",
    aggressor_corporation: "Bad Corp",
    aggressor_alliance: "Bad Alliance",
    reinforce_exit_time: "2026-12-30T18:00:00Z",
    reinforce_exit_time_local: "2026-12-30T21:00:00+03:00",
  });
  assert.equal(app.details.pilot, "New Nick");
  assert.equal(app.details.corporation, "Kazma Test Corp");
  assert.match(app.details.application_text, /^Hi there, it's me\. x+$/);
  assert.equal(app.details.application_text.length, MAX_PLAYER_TEXT);
  // structureName from the text wins over a structure lookup.
  assert.equal(moon.details.structure, "Amamake - Drill");
  assert.equal(moon.details.moon, "Amamake II - Moon 1");
  assert.equal(moon.details.ready_time_local, "2027-01-03T15:00:00+03:00");
  assert.equal(moon.details.auto_time, "2027-01-03T15:00:00Z");
  assert.equal(moon.details.started_by, "Bad Bart");
  assert.deepEqual(fuel.details, {});

  const [ava, bob, cal, dee] = r.characters;
  assert.equal(ava.count, 8);
  assert.equal(ava.attention_count, 6);
  assert.deepEqual(ava.notifications.map((n: any) => [n.notification_id, n.type, n.title, n.category, n.sender]), [
    [100, "InsurancePayoutMsg", "Insurance payout", "other", "CONCORD"],
    [99, "BrandNewThingV3", "Brand new thing", "other", null],
  ]);
  assert.deepEqual(ava.notifications[1].details, {});
  assert.equal(ava.notifications[0].timestamp_local, "2026-12-27T11:00:00+03:00");
  assert.equal(ava.notifications[0].is_read, false);
  assert.equal(bob.attention_count, 1);
  assert.deepEqual(bob.notifications.map((n: any) => n.type), ["KillReportVictim"]);

  assert.match(cal.error, /missing the esi-characters\.read_notifications\.v1 scope/);
  assert.match(cal.error, /eve-wingman login/);
  assert.match(dee.error, /403/);
});

test("notifications: a character without the scope costs no request", async () => {
  const { ctx, calls } = fakeContext(handler, [CAL]);
  const r = (await notifications(ctx, { now: NOW })) as any;
  assert.match(r.characters[0].error, /missing the esi-characters\.read_notifications\.v1 scope/);
  assert.deepEqual(r.attention, []);
  assert.deepEqual(calls, []);
});

test("notifications: days, category, attention_only and limit", async () => {
  const { ctx } = fakeContext(handler, [AVA]);
  const old = (await notifications(ctx, { now: NOW, days: 60 })) as any;
  assert.equal(old.characters[0].count, 9);
  assert.equal(old.attention[old.attention.length - 1].type, "StructureDestroyed");
  assert.equal((await notifications(ctx, { now: NOW, days: 9999 }) as any).days, 90);

  const war = (await notifications(ctx, { now: NOW, category: "war" })) as any;
  assert.deepEqual(war.attention.map((n: any) => n.type), ["WarDeclared"]);
  assert.equal(war.characters[0].count, 1);

  const only = (await notifications(ctx, { now: NOW, attentionOnly: true })) as any;
  assert.equal(only.characters[0].count, 6);
  assert.deepEqual(only.characters[0].notifications, []);

  const top = (await notifications(ctx, { now: NOW, limit: 2 })) as any;
  assert.deepEqual(top.attention.map((n: any) => n.type), ["StructureUnderAttack", "WarDeclared"]);
  assert.equal(top.characters[0].more_available, true);
  assert.equal((await notifications(ctx, { now: NOW, limit: 0 }) as any).limit, 1);
});

test("notifications: names that do not resolve leave #id, the call still answers", async () => {
  const lonely = (req: FakeRequest): FakeReply | undefined => {
    if (req.path === "/universe/names") return { status: 404, body: { error: "Ensure all IDs are valid before resolving." } };
    if (/^\/characters\/\d+\/notifications$/.test(req.path)) return { body: AVA_NOTES.slice(0, 3) };
    return undefined; // planets, moons and structures answer 404
  };
  const { ctx } = fakeContext(lonely, [AVA]);
  const r = (await notifications(ctx, { now: NOW })) as any;
  const [attack, , poco] = r.attention;
  assert.equal(attack.details.system, `#${SYSTEM}`);
  assert.equal(attack.details.structure, `Structure #${STRUCTURE}`);
  assert.equal(attack.details.corporation, "Bad Corp"); // from the text itself
  assert.equal(poco.details.planet, `Planet #${PLANET}`);
  assert.equal(attack.sender, `#${OWN_CORP}`);
});
