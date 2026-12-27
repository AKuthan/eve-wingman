/**
 * Offline fixture tests for the chat log reader and the kill radar: file names,
 * UTF-16 logs with a BOM per line, positions from Local, idle characters left out,
 * watched kills within reach, same-system kills, the wider-window fallback, chat
 * keyword alerts, once-only notification and the Task Scheduler launcher.
 * Temp-dir logs, fake ESI and fake zKillboard, no network.
 */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { characterPositions, chatlogCandidates, decodeLog, lastSystem, parseLog, parseLogName, recentLogs } from "../chatlog.js";
import { radarLauncherScript, taskXml } from "../notifyTask.js";
import { type RadarSettings, editWatch, formatRadar, loadRadarState, radarScan, radarSettings, runRadar } from "../radar.js";
import { type FakeReply, type FakeRequest, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const HUNTERS = 99000001;
const MINERS = 99000003;
const USSAD = 30002987;
const IBASH = 30002986;
const AMOD = 30003000;
const NULL_SYS = 30004000;
const TALOS = 4308;
const RETRIEVER = 17478;
const CAPSULE = 670;

const NAMES: Record<number, string> = {
  [HUNTERS]: "Hunters Alliance",
  [MINERS]: "Miners Alliance",
  [TALOS]: "Talos",
  [RETRIEVER]: "Retriever",
  [CAPSULE]: "Capsule",
};
const SYSTEMS: Record<number, { name: string; sec: number }> = {
  [USSAD]: { name: "Ussad", sec: 0.16 },
  [IBASH]: { name: "Ibash", sec: 0.2 },
  [AMOD]: { name: "Amod", sec: 0.31 },
  [NULL_SYS]: { name: "XHQ-7V", sec: -0.2 },
};
const ROUTES: Record<string, number[]> = {
  [`${IBASH}/${USSAD}`]: [IBASH, USSAD],
  [`${AMOD}/${USSAD}`]: [AMOD, 1, 2, 3, USSAD],
};

function esi(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path === "/universe/ids" && req.method === "POST") {
    const n = (req.body as string[])[0].toLowerCase();
    if (n === "hunters alliance") return { body: { alliances: [{ id: HUNTERS, name: "Hunters Alliance" }] } };
    if (n === "hunter pilot") return { body: { characters: [{ id: 9001, name: "Hunter Pilot" }] } };
    const sys = Object.entries(SYSTEMS).find(([, s]) => s.name.toLowerCase() === n);
    return { body: sys ? { systems: [{ id: Number(sys[0]), name: sys[1].name }] } : {} };
  }
  let m = /^\/universe\/systems\/(\d+)$/.exec(req.path);
  if (m && SYSTEMS[+m[1]]) return { body: { name: SYSTEMS[+m[1]].name, security_status: SYSTEMS[+m[1]].sec, constellation_id: 20000001, stargates: [] } };
  if (/^\/universe\/constellations\//.test(req.path)) return { body: { region_id: 10000036 } };
  m = /^\/route\/(\d+\/\d+)$/.exec(req.path);
  if (m && ROUTES[m[1]]) return { body: ROUTES[m[1]] };
  return undefined; // no route to or from null-sec here: like wormhole space
}

const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
const hunter = { character_id: 9001, corporation_id: 98000001, alliance_id: HUNTERS, ship_type_id: TALOS };
const miner = (ship: number) => ({ character_id: 9003, corporation_id: 98000003, alliance_id: MINERS, ship_type_id: ship });
const km = (id: number, minutesAgo: number, system: number, victim: object, attackers: object[], zkb: object = {}) => ({
  killmail_id: id, killmail_time: iso(minutesAgo), solar_system_id: system, victim, attackers, zkb: { hash: `h${id}`, totalValue: id * 1e6, ...zkb },
});

function zkb(path: string): unknown {
  switch (path) {
    case `/kills/allianceID/${HUNTERS}/pastSeconds/3600/`:
      return [
        km(1, 10, USSAD, miner(RETRIEVER), [hunter]), // 1 jump from Alpha
        km(2, 5, NULL_SYS, miner(RETRIEVER), [hunter]), // no stargate route
        km(3, 90, USSAD, miner(RETRIEVER), [hunter]), // outside the window
      ];
    case "/kills/characterID/9001/pastSeconds/3600/":
      return [km(1, 10, USSAD, miner(RETRIEVER), [hunter])]; // the same kill, found through the pilot
    case `/kills/solarSystemID/${IBASH}/pastSeconds/3600/`:
      return [
        km(4, 20, IBASH, { ...hunter, ship_type_id: CAPSULE }, [miner(RETRIEVER)]), // someone else, in Alpha's system
        km(5, 15, IBASH, miner(RETRIEVER), [{ faction_id: 500011, ship_type_id: 1 }], { npc: true }),
      ];
    // The one-hour URL for Amod answers 404: the two-hour URL is used instead.
    case `/kills/solarSystemID/${AMOD}/pastSeconds/7200/`:
      return [];
  }
  return undefined;
}

// ---- chat log fixtures -------------------------------------------------------------

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 14);
const fileName = (channel: string, startedMinutesAgo: number, listenerId: number) => {
  const s = stamp(NOW - startedMinutesAgo * 60_000);
  return `${channel}_${s.slice(0, 8)}_${s.slice(8)}_${listenerId}.txt`;
};
const eveTime = (minutesAgo: number) => iso(minutesAgo).replace(/-/g, ".").replace("T", " ").replace("Z", "");

/** A log as the client writes it: UTF-16LE, a BOM at the start and before every message. */
function logBytes(channel: string, listener: string, lines: [number, string, string][]) {
  const header = [
    "", "", "",
    "        ---------------------------------------------------------------", "",
    `          Channel ID:      ${channel.toLowerCase()}`,
    `          Channel Name:    ${channel}`,
    `          Listener:        ${listener}`,
    "          Session started: 2026.12.18 06:00:00",
    "        ---------------------------------------------------------------", "",
  ].join("\r\n");
  const body = lines.map(([ago, sender, text]) => `\uFEFF[ ${eveTime(ago)} ] ${sender} > ${text}\r\n`).join("");
  return Buffer.from("\uFEFF" + header + "\r\n" + body, "utf16le");
}

async function makeLogs() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ew-chat-"));
  const write = async (name: string, bytes: Buffer, mtimeMinutesAgo = 1) => {
    const file = path.join(dir, name);
    await fs.writeFile(file, bytes);
    const t = new Date(NOW - mtimeMinutesAgo * 60_000);
    await fs.utimes(file, t, t);
  };
  // Alpha: Ussad, then Ibash. An older session's Local says Amod and must lose.
  await write(fileName("Local", 600, 111), logBytes("Local", "Alpha One", [[590, "EVE System", "Channel changed to Local : Amod"]]), 500);
  await write(
    fileName("Local", 180, 111),
    logBytes("Local", "Alpha One", [
      [179, "EVE System", "Channel changed to Local : Ussad"],
      [100, "Bad Guy", "nice ship : shame about it"],
      [60, "EVE System", "Channel changed to Local : Ibash"],
    ]),
    60,
  );
  const corp: [number, string, string][] = [
    [179, "EVE System", "Channel changed to Corp : Test Corp"],
    [120, "Friend", "neut in Ibash an hour ago"], // before chatSince
    [8, "Friend", "NEUT in Ussad, Talos"],
    [7, "Alpha One", "neut? where"], // Alpha's own line, also in Beta's log
    [6, "Friend", "nothing to see"],
  ];
  await write(fileName("Corp", 180, 111), logBytes("Corp", "Alpha One", corp));
  // Beta: in Amod, sees the same Corp channel.
  await write(fileName("Local", 170, 222), logBytes("Local", "Beta Two", [[169, "EVE System", "Channel changed to Local : Amod"]]), 169);
  await write(fileName("Corp", 170, 222), logBytes("Corp", "Beta Two", corp));
  // Gamma: last written 20 hours ago, so not playing.
  await write(fileName("Local", 1300, 333), logBytes("Local", "Gamma Three", [[1299, "EVE System", "Channel changed to Local : Ussad"]]), 1200);
  // Not a chat log name.
  await write("notes.txt", Buffer.from("x"));
  return dir;
}

const SETTINGS: RadarSettings = { watch: ["hunters alliance", "Nobody Here"], keywords: ["neut"], jumps: 5, localKills: true };

test("chat log names, UTF-16 decoding, header and the last system change", () => {
  assert.deepEqual(parseLogName("Local_20261218_061054_2122080299.txt"), { channel: "Local", started: Date.UTC(2026, 11, 18, 6, 10, 54), listenerId: "2122080299" });
  assert.deepEqual(parseLogName("Private Chat (2)_20261218_061054.txt"), { channel: "Private Chat (2)", started: Date.UTC(2026, 11, 18, 6, 10, 54), listenerId: null });
  assert.equal(parseLogName("notes.txt"), null);

  const log = parseLog(decodeLog(logBytes("Local", "Alpha One", [
    [30, "EVE System", "Channel changed to Local : Ussad"],
    [20, "Bad Guy", "a > b : c"],
    [10, "EVE System", "Channel changed to Local : J004317"],
  ])) + "second line of nothing\r\n");
  assert.equal(log.channel, "Local");
  assert.equal(log.listener, "Alpha One");
  assert.deepEqual(log.lines[1], { time: iso(20), sender: "Bad Guy", text: "a > b : c" });
  assert.equal(log.lines[2].text, "Channel changed to Local : J004317\nsecond line of nothing");
  assert.deepEqual(lastSystem(log.lines.slice(0, 2)), { system: "Ussad", time: iso(30) });
  assert.equal(lastSystem([log.lines[1]]), null);

  assert.deepEqual(chatlogCandidates("X:\\logs", { EVE_CHATLOG_DIR: "Y:\\logs", OneDrive: "C:\\od" }, "C:\\Users\\u"), [
    "X:\\logs",
    "Y:\\logs",
    path.join("C:\\Users\\u", "Documents", "EVE", "logs", "Chatlogs"),
    path.join("C:\\od", "Documents", "EVE", "logs", "Chatlogs"),
  ]);
});

test("positions: newest Local session per character, idle characters left out", async () => {
  const dir = await makeLogs();
  try {
    const files = await recentLogs(dir, NOW);
    assert.equal(files.length, 6, "notes.txt is ignored");
    assert.deepEqual(await characterPositions(files, 12, NOW), [
      { character: "Alpha One", system: "Ibash", since: iso(60), last_seen: iso(1) },
      { character: "Beta Two", system: "Amod", since: iso(169), last_seen: iso(1) },
    ]);
    assert.equal((await characterPositions(files, 24, NOW)).length, 3, "a longer idle limit brings Gamma back");
    assert.equal((await recentLogs(dir, NOW + 4 * 86_400_000)).length, 0, "sessions older than three days are not read");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("radar_check: watched kills within reach, same-system kills, chat alerts, errors", async () => {
  const dir = await makeLogs();
  try {
    const files = await recentLogs(dir, NOW);
    const { ctx, zkbCalls } = fakeContext(esi, [], zkb);
    const r = await radarScan(ctx, { settings: SETTINGS, now: NOW, files, chatSince: NOW - 60 * 60_000 });
    assert.deepEqual(r.positions.map((p) => [p.character, p.system, p.known_system]), [["Alpha One", "Ibash", true], ["Beta Two", "Amod", true]]);
    assert.deepEqual(r.watching, [{ name: "Hunters Alliance", kind: "alliance" }]);
    assert.match(r.errors[0], /watch "Nobody Here": no alliance, corporation or character named/);
    assert.equal(r.errors.length, 1, "the Amod 404 is covered by the wider window");
    assert.ok(zkbCalls.includes(`/kills/solarSystemID/${AMOD}/pastSeconds/7200/`));

    // The null-sec kill has no route, the 90-minute one is too old, the NPC kill is not a threat.
    assert.deepEqual(r.kills.map((k) => k.killmail_id), [1, 4]);
    const [watched, local] = r.kills;
    assert.deepEqual(watched.watched, ["Hunters Alliance"]);
    assert.equal(watched.priority, false, "watched only through the alliance");
    assert.deepEqual(watched.nearest, { character: "Alpha One", from: "Ibash", jumps: 1 });
    assert.deepEqual([watched.system, watched.security, watched.minutes_ago, watched.victim_ship, watched.victim_group, watched.pod], ["Ussad", 0.2, 10, "Retriever", "Miners Alliance", false]);
    assert.equal(Date.parse(watched.time_local!), Date.parse(watched.time));
    assert.deepEqual(local.watched, []);
    assert.deepEqual(local.nearest, { character: "Alpha One", from: "Ibash", jumps: 0 });
    assert.deepEqual([local.attacker_group, local.victim_ship, local.pod, local.value], ["Miners Alliance", "Capsule", true, 4e6]);

    // One alert for the line both characters logged; older lines, the user's own characters and non-matching lines are out.
    assert.deepEqual(r.chat.map((c) => [c.channel, c.sender, c.text, c.matched]), [["Corp", "Friend", "NEUT in Ussad, Talos", "neut"]]);

    const named = await radarScan(ctx, { settings: { ...SETTINGS, watch: ["Hunters Alliance", "hunter pilot"] }, now: NOW, files });
    assert.deepEqual(named.watching, [{ name: "Hunters Alliance", kind: "alliance" }, { name: "Hunter Pilot", kind: "character" }]);
    assert.deepEqual(named.kills.map((k) => [k.killmail_id, k.priority, k.watched]), [[1, true, ["Hunter Pilot", "Hunters Alliance"]], [4, false, []]]);

    const near = await radarScan(ctx, { settings: { ...SETTINGS, jumps: 0, localKills: false }, now: NOW, files });
    assert.deepEqual(near.kills, [], "one jump away is outside a reach of 0, and same-system kills are off");
    assert.deepEqual(near.chat, [], "no chat check without chatSince");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("radar: each kill and chat line notified once; state kept only after a successful toast", async () => {
  const dir = await makeLogs();
  const stateFile = path.join(dir, "radar-state.json");
  try {
    const files = await recentLogs(dir, NOW);
    const { ctx } = fakeContext(esi, [], zkb);
    const toasts: { title: string; body: string[] }[] = [];
    const notifier = (title: string, body: string[]) => void toasts.push({ title, body });
    const settings = { ...SETTINGS, watch: ["Hunters Alliance"] };

    const dry = await runRadar(ctx, { settings, files, stateFile, now: NOW, dryRun: true, notifier });
    assert.equal(dry.kills.length, 2);
    assert.equal(toasts.length, 0);
    assert.deepEqual((await loadRadarState(stateFile)).seen, {}, "a dry run saves nothing");

    await assert.rejects(runRadar(ctx, { settings, files, stateFile, now: NOW, notifier: () => { throw new Error("toast failed"); } }), /toast failed/);
    assert.equal((await loadRadarState(stateFile)).last_run, undefined, "nothing saved when the toast fails");

    const first = await runRadar(ctx, { settings, files, stateFile, now: NOW, notifier });
    assert.equal(first.kills.length, 2);
    assert.equal(first.chat.length, 0, "the first run reports no chat history");
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].title, "EVE radar: Miners Alliance · Ibash (aynı sistem) +1");
    assert.match(toasts[0].body[0], /^Ibash 0\.2 · aynı sistem \(Alpha One\) · Miners Alliance → Capsule · \d\d:\d\d$/);
    assert.match(toasts[0].body[1], /^Ussad 0\.2 · 1 jump \(Alpha One\) · Hunters Alliance → Retriever · \d\d:\d\d$/);

    const again = await runRadar(ctx, { settings, files, stateFile, now: NOW + 60_000, notifier });
    assert.deepEqual([again.kills.length, again.chat.length, again.message], [0, 0, null]);
    assert.equal(toasts.length, 1);

    // A run that last finished 10 minutes ago picks up the chat line from 8 minutes ago, once.
    const state = await loadRadarState(stateFile);
    await fs.writeFile(stateFile, JSON.stringify({ ...state, last_run: iso(10) }));
    const chat = await runRadar(ctx, { settings, files, stateFile, now: NOW, notifier });
    assert.deepEqual([chat.kills.length, chat.chat.length], [0, 1]);
    assert.equal(toasts[1].title, 'EVE radar: sohbette "neut"');
    assert.deepEqual(toasts[1].body, ["Corp · Friend: NEUT in Ussad, Talos"]);
    await fs.writeFile(stateFile, JSON.stringify({ ...(await loadRadarState(stateFile)), last_run: iso(10) }));
    assert.equal((await runRadar(ctx, { settings, files, stateFile, now: NOW, notifier })).chat.length, 0);
    assert.equal(toasts.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("radar settings defaults, message overflow and the task launcher", () => {
  assert.deepEqual(radarSettings({}), { watch: [], keywords: [], jumps: 5, localKills: true, chatlogs: undefined });
  assert.deepEqual(radarSettings({ radar: { watch: ["A"], jumps: 0, localKills: false } }), { watch: ["A"], keywords: [], jumps: 0, localKills: false, chatlogs: undefined });

  const kill = (id: number, jumps: number) => ({
    killmail_id: id, time: iso(id), time_local: "2026-12-18T12:00:00+03:00", minutes_ago: id, system: "Ussad", security: -0, watched: ["Hunters Alliance"], priority: false,
    nearest: { character: "Alpha One", from: "Ibash", jumps }, victim_ship: null, victim_group: null, pod: false, attacker_group: null, attackers: 1, value: 0, url: "",
  });
  const m = formatRadar([kill(1, 4), kill(2, 2), kill(3, 3), kill(4, 5), kill(5, 1)], []);
  assert.equal(m.title, "EVE radar: Hunters Alliance · Ussad (1 jump) +4");
  assert.equal(m.body.length, 4);
  assert.equal(m.body[0], "Ussad 0.0 · 1 jump (Alpha One) · Hunters Alliance → ? · 12:00");
  assert.equal(m.body[3], "+2 daha");

  const p = formatRadar([kill(1, 1), { ...kill(2, 5), priority: true, watched: ["Hunter Pilot", "Hunters Alliance"] }], []);
  assert.equal(p.title, "EVE radar ⚠ PİLOT: Hunter Pilot · Ussad (5 jump) +1", "a named pilot leads even when farther away");
  assert.equal(p.body[0], "⚠ Ussad 0.0 · 5 jump (Alpha One) · Hunter Pilot, Hunters Alliance → ? · 12:00");
  assert.ok(!p.body[1].startsWith("⚠"));

  assert.deepEqual(editWatch(["A Corp", "B Pilot"], ["a corp", " C Pilot "], ["b pilot"]), ["A Corp", "C Pilot"]);
  assert.throws(() => editWatch(["A Corp"], [], ["Nobody"]), /Not on the watch list: Nobody/);
  assert.throws(() => editWatch(Array.from({ length: 10 }, (_, i) => `N${i}`), ["One More"], []), /At most 10/);

  const s = radarLauncherScript("C:\\Program Files\\nodejs\\node.exe", "D:\\Projects\\eve mcp\\dist\\cli.js", "C:\\Cfg\\eve-wingman");
  assert.match(s, /sh\.Run """C:\\Program Files\\nodejs\\node\.exe"" ""D:\\Projects\\eve mcp\\dist\\cli\.js"" radar --log", 0, False/);
  assert.match(s, /EVE_WINGMAN_CONFIG_DIR"\) = "C:\\Cfg\\eve-wingman"/);
  const x = taskXml("C:\\radar-launcher.vbs", 2, new Date(2026, 11, 18, 8, 0, 0), "Kills <near> you");
  assert.match(x, /<Interval>PT2M<\/Interval>/);
  assert.match(x, /<Description>Kills &lt;near&gt; you<\/Description>/);
});
