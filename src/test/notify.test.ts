/**
 * Offline fixture tests for `eve-wingman notify`: window filter, once-per-program
 * dedupe, error dedupe, state pruning, message text, state saved only after a
 * successful toast, dry run, and the Task Scheduler launcher script.
 */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MAX_BODY_LINES, type ExtractorAlert, type StorageAlert, checkExtractors, emptyState, formatMessage, loadState, runNotify } from "../notify.js";
import { launcherScript, physicalConfigDir, taskXml } from "../notifyTask.js";
import { type FakeReply, type FakeRequest, character, fakeContext, isoIn, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const PLANETS = "esi-planets.manage_planets.v1";
const IVY = character(3001, "Ivy India", [PLANETS]);
const JAY = character(3002, "Jay Juliet", [PLANETS]); // 403 on planets

const NAMES: Record<number, string> = { 30000142: "Jita", 2268: "Aqueous Liquids", 2073: "Microorganisms", 2267: "Base Metals", 3645: "Water", 2544: "Barren Launchpad" };

const T = { soon: isoIn(1), later: isoIn(5), gone: isoIn(-1), viewed: isoIn(-3) };

const extractor = (pin_id: number, product_type_id: number, expiry_time: string) => ({
  pin_id,
  type_id: 2848,
  expiry_time,
  extractor_details: { product_type_id, cycle_time: 1800, qty_per_cycle: 100, heads: [{}, {}] },
});

let layouts: Record<number, unknown[]> = {};
let routes: Record<number, unknown[]> = {};
const resetLayouts = () => {
  routes = {};
  layouts = {
    40000101: [extractor(1, 2268, T.soon), extractor(2, 2073, T.later)],
    40000102: [extractor(3, 2267, T.gone)],
  };
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  if (req.path === "/characters/3001/planets")
    return {
      body: Object.keys(layouts).map((id) => ({
        planet_id: Number(id),
        planet_type: "barren",
        solar_system_id: 30000142,
        upgrade_level: 5,
        num_pins: 3,
        owner_id: 3001,
        last_update: T.viewed,
      })),
    };
  if (req.path === "/characters/3002/planets") return { status: 403, body: { error: "token is revoked" } };
  const m = /^\/characters\/3001\/planets\/(\d+)$/.exec(req.path);
  if (m) return { body: { links: [], routes: routes[Number(m[1])] ?? [], pins: layouts[Number(m[1])] } };
  const p = /^\/universe\/planets\/(\d+)$/.exec(req.path);
  if (p) return { body: { name: `Planet ${p[1]}`, planet_id: Number(p[1]), system_id: 30000142, type_id: 11, position: {} } };
  const t = /^\/universe\/types\/(\d+)$/.exec(req.path);
  if (t) return { body: t[1] === "2544" ? { volume: 0, capacity: 10_000 } : { volume: 0.5 } };
  return undefined;
}

test("checkExtractors reports storage that gets full within the window, once per colony snapshot", async () => {
  // Viewed 3 h ago; about 1 m3 free, so the first extractor cycle after that overflows.
  const full = (pin_id: number) => ({ pin_id, type_id: 2544, contents: [{ type_id: 3645, amount: 19_998 }] });
  const running = { ...extractor(1, 2268, isoIn(20)), install_time: T.viewed, last_cycle_start: T.viewed };
  layouts = { 40000201: [running, full(2)], 40000202: [full(3)] }; // the second one is full but nothing flows in
  routes = { 40000201: [{ route_id: 1, source_pin_id: 1, destination_pin_id: 2, content_type_id: 2268, quantity: 1000 }] };
  const { ctx, unmatched } = fakeContext(handler, [IVY, JAY]);
  const first = await checkExtractors(ctx, 2, emptyState());
  assert.deepEqual(unmatched, []);
  assert.deepEqual(first.storage.map((s) => [s.planet, s.structure]), [["Planet 40000201", "Barren Launchpad"]]);
  assert.ok(first.storage[0].hours_until_full < 0, "already full by now");
  assert.equal(first.errors.length, 1, "the failing character is reported once, not twice");
  const second = await checkExtractors(ctx, 2, first.state);
  assert.equal(second.storage.length, 0);

  // Emptier, so it gets full later than the window.
  layouts[40000201] = [running, { ...full(2), contents: [{ type_id: 3645, amount: 17_000 }] }];
  const later = await checkExtractors(fakeContext(handler, [IVY]).ctx, 2, emptyState());
  assert.equal(later.storage.length, 0);
});

test("formatMessage lists storage first, full and filling", () => {
  const s = (over: Partial<StorageAlert>): StorageAlert => ({
    character: "Ivy India",
    planet: "Jita V",
    structure: "Barren Launchpad",
    full_at: "2026-11-23T10:00:00Z",
    full_at_local: "2026-11-23T13:00:00+03:00",
    hours_until_full: 1.5,
    ...over,
  });
  const m = formatMessage([], [], 2, [s({}), s({ hours_until_full: -0.5 })]);
  assert.equal(m.title, "EVE PI: 1 depo 2 saat içinde doluyor (tahmini), 1 depo doldu (tahmini)");
  assert.deepEqual(m.body, [
    "Ivy India · Jita V · Barren Launchpad — 13:00 dolar (1 sa 30 dk)",
    "Ivy India · Jita V · Barren Launchpad — doldu 13:00",
  ]);
});

test("checkExtractors reports programs within the window once, and errors once a day", async () => {
  resetLayouts();
  const { ctx, unmatched } = fakeContext(handler, [IVY, JAY]);
  const first = await checkExtractors(ctx, 2, emptyState());
  assert.deepEqual(unmatched, []);
  assert.deepEqual(
    first.alerts.map((a) => [a.product, a.expired]),
    [
      ["Base Metals", true],
      ["Aqueous Liquids", false],
    ],
    "expired + within 2 h, sorted by expiry; the 5 h one is outside the window",
  );
  assert.equal(first.errors.length, 1);
  assert.equal(first.errors[0].character, JAY.name);

  const second = await checkExtractors(ctx, 2, first.state);
  assert.deepEqual(second.alerts, [], "same programs are not reported again");
  assert.deepEqual(second.errors, [], "same error is not reported again within a day");

  const nextDay = await checkExtractors(ctx, 2, second.state, Date.now() + 25 * 3_600_000);
  assert.equal(nextDay.errors.length, 1, "error is reported again after a day");

  // A new program on the same planet (new expiry_time) is a new alert.
  const renewed = isoIn(1.5);
  layouts[40000101] = [extractor(1, 2268, renewed), extractor(2, 2073, T.later)];
  const third = await checkExtractors(ctx, 2, second.state);
  assert.deepEqual(
    third.alerts.map((a) => [a.product, a.expiry_time]),
    [["Aqueous Liquids", renewed]],
  );
});

test("checkExtractors prunes keys a week after expiry", async () => {
  resetLayouts();
  const { ctx } = fakeContext(handler, [IVY]);
  const stale = { version: 1 as const, sent: { "x|old": isoIn(-1), "x|keep": isoIn(10) } };
  const r = await checkExtractors(ctx, 2, stale);
  assert.ok(!("x|old" in r.state.sent));
  assert.ok("x|keep" in r.state.sent);
  const goneKey = Object.keys(r.state.sent).find((k) => k.includes("Base Metals"))!;
  const until = Date.parse(r.state.sent[goneKey]);
  assert.ok(Math.abs(until - (Date.parse(T.gone) + 7 * 86_400_000)) < 1000);
});

test("formatMessage: Turkish title, local HH:MM, remaining time, line cap", () => {
  const a = (over: Partial<ExtractorAlert>): ExtractorAlert => ({
    character: "Ivy India",
    system: "Jita",
    planet: "Jita IV",
    product: "Base Metals",
    expiry_time: "2026-11-23T10:00:00Z",
    expiry_time_local: "2026-11-23T13:00:00+03:00",
    hours_left: 1.5,
    expired: false,
    ...over,
  });
  const m = formatMessage([a({ expired: true, hours_left: -0.5 }), a({ product: "Aqueous Liquids" })], [], 2);
  assert.equal(m.title, "EVE PI: 1 extractor 2 saat içinde bitiyor, 1 extractor bitti");
  assert.deepEqual(m.body, [
    "Ivy India · Jita IV · Base Metals — bitti 13:00",
    "Ivy India · Jita IV · Aqueous Liquids — 13:00 (1 sa 30 dk)",
  ]);
  assert.equal(formatMessage([a({ hours_left: 0.25 })], [], 2).body[0].endsWith("(15 dk)"), true);

  const many = formatMessage(Array.from({ length: 7 }, (_, i) => a({ planet: `P${i}` })), [{ character: "Jay", error: "boom" }], 2);
  assert.equal(many.body.length, MAX_BODY_LINES);
  assert.equal(many.body[MAX_BODY_LINES - 1], "+5 daha");

  const onlyErr = formatMessage([], [{ character: "Jay", error: "boom" }], 2);
  assert.equal(onlyErr.title, "EVE Wingman: PI kontrol edilemedi");
  assert.deepEqual(onlyErr.body, ["Jay: hata — boom"]);
});

test("runNotify toasts once, saves state only after a successful toast, dry run writes nothing", async () => {
  resetLayouts();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ew-notify-"));
  const stateFile = path.join(dir, "notify-state.json");
  try {
    const { ctx } = fakeContext(handler, [IVY]);

    const dry = await runNotify(ctx, { hours: 2, dryRun: true, stateFile, notifier: () => assert.fail("no toast in dry run") });
    assert.equal(dry.alerts.length, 2);
    await assert.rejects(fs.access(stateFile), "dry run does not write state");

    await assert.rejects(
      runNotify(ctx, { hours: 2, stateFile, notifier: () => { throw new Error("toast broke"); } }),
      /toast broke/,
    );
    await assert.rejects(fs.access(stateFile), "failed toast leaves state untouched so the next run retries");

    const toasts: { title: string; body: string[] }[] = [];
    const notifier = (title: string, body: string[]) => void toasts.push({ title, body });
    const r1 = await runNotify(ctx, { hours: 2, stateFile, notifier });
    assert.equal(r1.alerts.length, 2);
    assert.equal(toasts.length, 1, "one toast for all alerts");
    assert.match(toasts[0].body.join("\n"), /\+03:00|\d\d:\d\d/);
    assert.equal(Object.keys((await loadState(stateFile)).sent).length, 2);

    const r2 = await runNotify(ctx, { hours: 2, stateFile, notifier });
    assert.equal(r2.alerts.length, 0);
    assert.equal(toasts.length, 1, "nothing new, no toast");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("loadState tolerates a missing or corrupt file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ew-notify-"));
  try {
    const f = path.join(dir, "s.json");
    assert.deepEqual(await loadState(f), emptyState());
    await fs.writeFile(f, "{not json", "utf8");
    assert.deepEqual(await loadState(f), emptyState());
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("launcher script pins the config dir and runs node hidden with quoted paths", () => {
  const s = launcherScript("C:\Program Files\nodejs\node.exe", "D:\Projects\eve mcp\dist\cli.js", 2, "C:\Cfg \"x\"\eve-wingman");
  assert.ok(s.includes(`sh.Environment("Process")("EVE_WINGMAN_CONFIG_DIR") = "C:\Cfg ""x""\eve-wingman"`), s);
  assert.ok(
    s.includes(`sh.Run """C:\Program Files\nodejs\node.exe"" ""D:\Projects\eve mcp\dist\cli.js"" notify --hours 2 --log", 0, False`),
    s,
  );
});

test("task XML: interval, battery and catch-up settings, escaped launcher path", () => {
  const x = taskXml("C:\A&B\notify-launcher.vbs", 30, new Date(2026, 10, 23, 8, 0, 0));
  assert.match(x, /<StartBoundary>2026-11-23T08:00:00<\/StartBoundary>/);
  assert.match(x, /<Interval>PT30M<\/Interval>/);
  assert.match(x, /<DisallowStartIfOnBatteries>false</);
  assert.match(x, /<StopIfGoingOnBatteries>false</);
  assert.match(x, /<StartWhenAvailable>true</);
  assert.match(x, /<LogonType>InteractiveToken</);
  assert.match(x, /<Arguments>&quot;C:\A&amp;B\notify-launcher.vbs&quot;<\/Arguments>/);
});

test("physicalConfigDir finds the MSIX redirect target holding the same config.json", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ew-msix-"));
  const prev = process.env.EVE_WINGMAN_CONFIG_DIR;
  try {
    const appdata = path.join(root, "Roaming");
    const local = path.join(root, "Local");
    const seenDir = path.join(appdata, "eve-wingman");
    const other = path.join(local, "Packages", "Other_1", "LocalCache", "Roaming", "eve-wingman");
    const target = path.join(local, "Packages", "Claude_abc", "LocalCache", "Roaming", "eve-wingman");
    for (const d of [seenDir, other, target]) await fs.mkdir(d, { recursive: true });
    await fs.writeFile(path.join(seenDir, "config.json"), '{"characters":[1]}');
    await fs.writeFile(path.join(other, "config.json"), '{"characters":[]}');
    await fs.writeFile(path.join(target, "config.json"), '{"characters":[1]}');
    // configDir() follows EVE_WINGMAN_CONFIG_DIR, so point it at the "seen" dir and pass env without it.
    process.env.EVE_WINGMAN_CONFIG_DIR = seenDir;
    const env = { APPDATA: appdata, LOCALAPPDATA: local };
    assert.equal(await physicalConfigDir(env), target);
    await fs.writeFile(path.join(target, "config.json"), '{"characters":[2]}');
    assert.equal(await physicalConfigDir(env), seenDir, "no matching package copy: use the dir as seen");
    assert.equal(await physicalConfigDir({ ...env, EVE_WINGMAN_CONFIG_DIR: seenDir }), seenDir, "explicit config dir wins");
  } finally {
    if (prev === undefined) delete process.env.EVE_WINGMAN_CONFIG_DIR;
    else process.env.EVE_WINGMAN_CONFIG_DIR = prev;
    await fs.rm(root, { recursive: true, force: true });
  }
});
