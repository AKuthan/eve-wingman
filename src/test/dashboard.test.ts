/**
 * Offline fixture tests for the local dashboard server (src/dashboard.ts).
 * Uses a fake ESI (no network, no keychain, no login) and a temporary web/ folder.
 */
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promises as fs, rmSync } from "node:fs";
import { test } from "node:test";
import { LoginError } from "../auth.js";
import { type CharacterRecord, SCOPES } from "../config.js";
import { type Dashboard, type LoginFn, MARKET_MAX_CHARS, MARKET_MAX_LINES, SECTIONS, resolveStatic, startDashboard } from "../dashboard.js";
import { localTimeZone } from "../time.js";
import { type FakeRequest, type FakeReply, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [
  "esi-planets.manage_planets.v1",
  "esi-skills.read_skillqueue.v1",
  "esi-wallet.read_character_wallet.v1",
  "esi-industry.read_character_jobs.v1",
  "esi-clones.read_clones.v1",
  "esi-characters.read_blueprints.v1",
  "esi-contracts.read_character_contracts.v1",
  "esi-markets.read_character_orders.v1",
  "esi-characters.read_notifications.v1",
  "esi-killmails.read_killmails.v1",
  "esi-industry.read_character_mining.v1",
];
const ANN = character(3001, "Ann Able", ALL);
const BEN = character(3002, "Ben Baker", ALL);

const handler = (req: FakeRequest): FakeReply | undefined => {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply({}, req);
  const m = /^\/characters\/(\d+)\/(.+)$/.exec(req.path);
  if (!m) return undefined;
  const id = Number(m[1]);
  switch (m[2]) {
    case "planets":
      return { body: [] };
    case "skillqueue":
      return { body: [] };
    case "wallet":
      return id === BEN.id ? { status: 403, body: { error: "token is not valid for scope(s)" } } : { body: 1234.5 };
    case "wallet/journal":
    case "wallet/transactions":
      return id === BEN.id ? { status: 403, body: { error: "token is not valid for scope(s)" } } : { body: [] };
    case "clones":
      return { body: { jump_clones: [] } };
    case "industry/jobs":
    case "mining":
    case "blueprints":
    case "contracts":
    case "orders":
    case "notifications":
    case "killmails/recent":
      return { body: [] };
  }
  return undefined;
};

// Temporary web/ folder with a file just outside it (top-level await: Node 18.12 has no root before/after hooks).
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "eve-wingman-dash-"));
// The commitment section reads the config file: an empty folder instead of the real one.
process.env.EVE_WINGMAN_CONFIG_DIR = path.join(tmpRoot, "config");
const webDir = path.join(tmpRoot, "web");
await fs.mkdir(path.join(webDir, "sub"), { recursive: true });
await fs.writeFile(path.join(webDir, "index.html"), "<!doctype html><title>dash</title>");
await fs.writeFile(path.join(webDir, "app.js"), "console.log(1)");
await fs.writeFile(path.join(webDir, "sub", "style.css"), "body{}");
await fs.writeFile(path.join(tmpRoot, "secret.txt"), "outside web dir");
process.on("exit", () => {
  try {
    rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Raw request so Host and the unnormalized path are sent exactly as given. */
function get(d: Dashboard, p: string, opts: { method?: string; host?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: d.port, path: p, method: opts.method ?? "GET", headers: { Host: opts.host ?? `127.0.0.1:${d.port}` } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function withDashboard(opts: Partial<Parameters<typeof startDashboard>[0]>, fn: (d: Dashboard, fake: ReturnType<typeof fakeContext>) => Promise<void>) {
  const fake = fakeContext(handler, [ANN, BEN]);
  const d = await startDashboard({ ctx: fake.ctx, port: 0, webDir, ...opts });
  try {
    await fn(d, fake);
  } finally {
    await d.close();
  }
}

test("/api/summary: all sections, timezone, generated_at and its _local twin, no-store", async () => {
  await withDashboard({}, async (d, { calls, unmatched }) => {
    const r = await get(d, "/api/summary");
    assert.equal(r.status, 200);
    assert.match(String(r.headers["content-type"]), /^application\/json/);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["access-control-allow-origin"], undefined, "no CORS");
    const s = JSON.parse(r.body);
    assert.deepEqual(Object.keys(s).sort(), ["blueprints", "clones", "contracts", "generated_at", "generated_at_local", "industry", "logins", "losses", "mining", "notifications", "orders", "pi", "pi_commitment", "pi_forecast", "pi_storage", "profile", "skill_queue", "timezone", "wallet", "wallet_activity", "wallet_income"]);
    assert.equal(s.timezone, localTimeZone());
    assert.match(s.generated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    assert.match(s.generated_at_local, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.equal(Math.abs(Date.parse(s.generated_at_local) - Date.parse(s.generated_at)) < 1000, true);

    // Sections are the functions' own output, unreshaped.
    assert.equal(s.pi.within_hours, 24 * 365);
    assert.deepEqual(s.pi.extractors, []);
    assert.deepEqual(s.pi.idle_colonies, []);
    assert.deepEqual(s.pi_storage.structures, []);
    assert.deepEqual(s.skill_queue.characters.map((c: any) => [c.character, c.empty]), [
      [ANN.name, true],
      [BEN.name, true],
    ]);
    assert.deepEqual(s.industry.characters.map((c: any) => c.count), [0, 0]);
    assert.deepEqual(s.mining.characters.map((c: any) => [c.character, c.total_quantity, c.sell_value]), [[ANN.name, 0, 0], [BEN.name, 0, 0]]);
    assert.deepEqual(s.blueprints.characters.map((c: any) => [c.originals, c.copies, c.blueprints]), [[0, 0, []], [0, 0, []]]);
    assert.equal(s.wallet.characters[0].balance, 1234.5);
    assert.ok(s.wallet.characters[1].error, "per-character error kept inside the section");
    assert.equal(s.wallet.total, 1234.5);
    assert.deepEqual(s.orders.characters.map((c: any) => [c.character, c.count]), [[ANN.name, 0], [BEN.name, 0]]);
    assert.deepEqual(s.pi_commitment, { configured: false });
    assert.equal(s.wallet_activity.characters[0].net, 0);
    assert.ok(s.wallet_activity.characters[1].error);
    assert.equal(s.wallet_income.totals.net, 0);
    assert.ok(s.wallet_income.characters[1].error);
    assert.deepEqual(s.clones.characters.map((c: any) => [c.character, c.jump_available]), [
      [ANN.name, true],
      [BEN.name, true],
    ]);
    assert.deepEqual(s.notifications.attention, []);
    assert.deepEqual(s.notifications.characters.map((c: any) => [c.character, c.count]), [[ANN.name, 0], [BEN.name, 0]]);
    assert.equal(s.losses.kind, "losses");
    assert.deepEqual(s.losses.characters.map((c: any) => [c.character, c.losses]), [[ANN.name, 0], [BEN.name, 0]]);
    assert.ok(!r.body.includes("fake-token"), "no tokens in the response");
    assert.ok(calls.length > 0);
    assert.deepEqual(unmatched, []);
  });
});

test("/api/summary: a section that throws becomes { error }, the others still return", async () => {
  const sections = {
    ...SECTIONS,
    industry: async () => {
      throw new Error("industry exploded");
    },
  };
  await withDashboard({ sections }, async (d) => {
    const s = JSON.parse((await get(d, "/api/summary")).body);
    assert.deepEqual(s.industry, { error: "industry exploded" });
    assert.ok(Array.isArray(s.pi.extractors));
    assert.ok(Array.isArray(s.skill_queue.characters));
    assert.equal(s.wallet.total, 1234.5);
  });
});

test("/api/summary: whole-ESI failure (no characters) gives each section its own error", async () => {
  const fake = fakeContext(handler, []);
  const d = await startDashboard({ ctx: fake.ctx, port: 0, webDir });
  try {
    const s = JSON.parse((await get(d, "/api/summary")).body);
    for (const k of ["pi", "pi_storage", "pi_forecast", "skill_queue", "industry", "mining", "blueprints", "wallet", "wallet_activity", "wallet_income", "contracts", "clones", "notifications", "losses"]) assert.match(s[k].error, /No characters logged in/, k);
    assert.ok(s.generated_at);
  } finally {
    await d.close();
  }
});

test("/api/summary: cached for 60 s, recomputed after the TTL", async () => {
  let clock = 1_000_000;
  await withDashboard({ now: () => clock }, async (d, { calls }) => {
    const first = await get(d, "/api/summary");
    const n = calls.length;
    assert.ok(n > 0);
    clock += 59_000;
    const second = await get(d, "/api/summary");
    assert.equal(calls.length, n, "second request within 60 s did not hit ESI");
    assert.equal(second.body, first.body, "identical cached body");
    clock += 2_000;
    await get(d, "/api/summary");
    assert.ok(calls.length > n, "recomputed after 60 s");
  });
});

test("/api/summary: concurrent requests share one computation", async () => {
  let runs = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = async () => {
    runs++;
    await gate;
    return { ok: 1 };
  };
  const sections = { pi: slow, pi_storage: async () => ({}), pi_forecast: async () => ({}), skill_queue: async () => ({}), industry: async () => ({}), mining: async () => ({}), blueprints: async () => ({}), wallet: async () => ({}), wallet_activity: async () => ({}), wallet_income: async () => ({}), contracts: async () => ({}), clones: async () => ({}), orders: async () => ({}), pi_commitment: async () => ({}), notifications: async () => ({}), losses: async () => ({}) };
  await withDashboard({ sections }, async (d) => {
    const reqs = Promise.all([get(d, "/api/summary"), get(d, "/api/summary"), get(d, "/api/summary")]);
    // Let all three requests reach the server before releasing the computation.
    await new Promise((r) => setTimeout(r, 100));
    release();
    const rs = await reqs;
    assert.equal(runs, 1);
    assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
    assert.equal(new Set(rs.map((r) => r.body)).size, 1);
  });
});

test("/api/health and static files", async () => {
  await withDashboard({}, async (d, { calls }) => {
    const h = await get(d, "/api/health");
    assert.equal(h.status, 200);
    assert.deepEqual(JSON.parse(h.body), { ok: true });
    assert.equal(h.headers["cache-control"], "no-store");

    const root = await get(d, "/");
    assert.equal(root.status, 200);
    assert.match(String(root.headers["content-type"]), /^text\/html/);
    assert.equal(root.body, "<!doctype html><title>dash</title>");
    assert.equal((await get(d, "/index.html?x=1")).body, root.body);
    assert.match(String((await get(d, "/app.js")).headers["content-type"]), /^text\/javascript/);
    assert.match(String((await get(d, "/sub/style.css")).headers["content-type"]), /^text\/css/);
    assert.equal((await get(d, "/missing.js")).status, 404);
    assert.equal((await get(d, "/sub")).status, 404, "directories are not served");
    assert.equal((await get(d, "/api/nope")).status, 404);

    const headReq = await get(d, "/", { method: "HEAD" });
    assert.equal(headReq.status, 200);
    assert.equal(headReq.body, "");
    assert.equal(calls.length, 0, "static files and health do not touch ESI");
  });
});

test("security: Host header, methods, path traversal", async () => {
  await withDashboard({}, async (d, { calls }) => {
    assert.equal((await get(d, "/api/health", { host: `localhost:${d.port}` })).status, 200);
    for (const host of ["evil.example.com", `evil.example.com:${d.port}`, "127.0.0.1", `127.0.0.1:${d.port + 1}`, `[::1]:${d.port}`, "localhost"]) {
      assert.equal((await get(d, "/api/summary", { host })).status, 403, host);
    }
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
      const r = await get(d, "/api/summary", { method });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers["access-control-allow-origin"], undefined);
    }
    for (const p of [
      "/../secret.txt",
      "/sub/../../secret.txt",
      "/%2e%2e/secret.txt",
      "/%2E%2E%2Fsecret.txt",
      "/sub/%2e%2e/%2e%2e/secret.txt",
      "/..%5csecret.txt",
      "/sub\\..\\..\\secret.txt",
      "/%5c..%5csecret.txt",
      `/${path.join(tmpRoot, "secret.txt").replace(/\\/g, "/")}`,
      "/C:/Windows/win.ini",
      "/%00index.html",
      "/%zz",
      "//etc/passwd",
    ]) {
      const r = await get(d, p);
      assert.ok(r.status === 404 || r.status === 403 || r.status === 400, `${p} -> ${r.status}`);
      assert.ok(!r.body.includes("outside web dir"), p);
    }
    assert.equal(calls.length, 0, "rejected requests never reach ESI");
  });
});

test("resolveStatic stays inside webDir", () => {
  const root = path.resolve("/srv/web");
  assert.equal(resolveStatic(root, "/"), path.join(root, "index.html"));
  assert.equal(resolveStatic(root, "/a/b.js"), path.join(root, "a", "b.js"));
  for (const p of ["/..", "/a/../../x", "/%2e%2e/x", "/a\\b", "/C:/x", "x", "/%"]) assert.equal(resolveStatic(root, p), null, p);
});

// ---- login --------------------------------------------------------------------------

const SECRET_URL = "https://login.example/authorize?state=SECRET-STATE&code_challenge=SECRET-CHALLENGE";

/** A login the test finishes by hand; opens SECRET_URL like the real one. */
function fakeLogin() {
  const runs: { resolve: (c: CharacterRecord) => void; reject: (err: unknown) => void }[] = [];
  const opened: string[] = [];
  const login: LoginFn = (open) =>
    new Promise((resolve, reject) => {
      runs.push({ resolve, reject });
      open(SECRET_URL);
    });
  return { login, openUrl: (u: string) => void opened.push(u), runs, opened };
}

interface PostOpts {
  path?: string;
  method?: string;
  host?: string;
  body?: string;
  /** undefined removes a header. */
  headers?: Record<string, string | undefined>;
}

/** POST /api/login as the dashboard page sends it, unless overridden. */
async function post(d: Dashboard, opts: PostOpts = {}): Promise<Res> {
  const { csrf_token } = JSON.parse((await get(d, "/api/login/status")).body);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries({
    Host: opts.host ?? `127.0.0.1:${d.port}`,
    Origin: `http://127.0.0.1:${d.port}`,
    "Content-Type": "application/json",
    "X-Eve-Wingman-Csrf": csrf_token as string,
    ...opts.headers,
  })) {
    if (v !== undefined) headers[k] = v;
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: d.port, path: opts.path ?? "/api/login", method: opts.method ?? "POST", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(opts.body ?? "{}");
  });
}

const status = async (d: Dashboard) => JSON.parse((await get(d, "/api/login/status")).body);
/** Lets the promise chain after runs[i].resolve() / reject() settle. */
const settle = () => new Promise((r) => setTimeout(r, 10));
const ANN_FULL = character(ANN.id, ANN.name, [...SCOPES]);

/** Runs fn with console.error / console.log captured. */
async function captureLog(fn: () => Promise<void>): Promise<string> {
  const { error, log } = console;
  const lines: string[] = [];
  console.error = console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.error = error;
    console.log = log;
  }
  return lines.join("\n");
}

test("/api/summary: logins lists each character's missing scopes", async () => {
  await withDashboard({}, async (d) => {
    const s = JSON.parse((await get(d, "/api/summary")).body);
    const want = SCOPES.filter((x) => !ALL.includes(x));
    assert.ok(want.length > 0);
    assert.deepEqual(s.logins.characters, [
      { character: ANN.name, character_id: ANN.id, missing_scopes: want },
      { character: BEN.name, character_id: BEN.id, missing_scopes: want },
    ]);
  });
});

test("login: success, then the cached summary is dropped", async () => {
  const f = fakeLogin();
  const chars = [ANN, BEN];
  const fake = fakeContext(handler, chars);
  let costRuns = 0;
  const d = await startDashboard({ ctx: fake.ctx, port: 0, webDir, now: () => 1_000_000, blueprintCost: async () => ({ run: ++costRuns }), ...f });
  try {
    assert.equal((await status(d)).state, "idle");
    const before = await get(d, "/api/summary");
    await get(d, "/api/blueprint-cost");
    assert.equal((await get(d, "/api/summary")).body, before.body, "cached");

    const r = await post(d, { body: JSON.stringify({ character_id: ANN.id }) });
    assert.equal(r.status, 202);
    const started = JSON.parse(r.body);
    assert.equal(started.state, "pending");
    assert.equal(started.joined, false);
    assert.deepEqual(started.requested, { id: ANN.id, name: ANN.name });
    assert.deepEqual(f.opened, [SECRET_URL], "the server opens the sign-in page");
    assert.equal((await get(d, "/api/summary")).body, before.body, "still cached while pending");

    chars[0] = ANN_FULL;
    f.runs[0].resolve(ANN_FULL);
    await settle();
    const st = await status(d);
    assert.equal(st.state, "success");
    assert.equal(st.attempt, started.attempt);
    assert.deepEqual(st.character, { id: ANN.id, name: ANN.name });
    assert.equal(st.mismatch, false);
    assert.deepEqual(st.missing_scopes, []);

    const after = JSON.parse((await get(d, "/api/summary")).body);
    assert.deepEqual(after.logins.characters[0].missing_scopes, [], "recomputed although the clock did not move");
    assert.equal(JSON.parse((await get(d, "/api/blueprint-cost")).body).run, 2, "the cached blueprint cost is dropped too");

    assert.equal((await post(d)).status, 202, "a finished login does not block the next one");
    assert.equal(f.runs.length, 2);
  } finally {
    await d.close();
  }
});

test("login: a summary being computed when the login ends is neither cached nor reused", async () => {
  const f = fakeLogin();
  const releases: (() => void)[] = [];
  const empty = async () => ({});
  const pi = async () => {
    const run = releases.length + 1;
    await new Promise<void>((r) => releases.push(r));
    return { run };
  };
  const sections = { pi, pi_storage: empty, pi_forecast: empty, skill_queue: empty, industry: empty, mining: empty, blueprints: empty, wallet: empty, wallet_activity: empty, wallet_income: empty, contracts: empty, clones: empty, orders: empty, pi_commitment: empty, notifications: empty, losses: empty };
  await withDashboard({ sections, ...f }, async (d) => {
    const old = get(d, "/api/summary");
    await post(d);
    await settle();
    f.runs[0].resolve(ANN_FULL);
    await settle();
    const fresh = get(d, "/api/summary");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(releases.length, 2, "the new request started its own computation");
    releases[1]();
    assert.equal(JSON.parse((await fresh).body).pi.run, 2);
    releases[0]();
    assert.equal(JSON.parse((await old).body).pi.run, 1);
    assert.equal(JSON.parse((await get(d, "/api/summary")).body).pi.run, 2, "the late old result did not overwrite the cache");
  });
});

test("login: another character than requested, and scopes still missing, are reported", async () => {
  const f = fakeLogin();
  await withDashboard(f, async (d) => {
    await post(d, { body: JSON.stringify({ character_id: ANN.id }) });
    f.runs[0].resolve(BEN);
    await settle();
    const st = await status(d);
    assert.equal(st.state, "success");
    assert.equal(st.mismatch, true);
    assert.deepEqual(st.requested, { id: ANN.id, name: ANN.name });
    assert.deepEqual(st.character, { id: BEN.id, name: BEN.name });
    assert.deepEqual(st.missing_scopes, SCOPES.filter((x) => !BEN.scopes.includes(x)));
  });
});

test("login: failures become codes; raw messages reach neither the API nor the log", async () => {
  const f = fakeLogin();
  await withDashboard(f, async (d) => {
    const cases: [unknown, string][] = [
      [new LoginError("timeout", "SECRET-MESSAGE"), "timeout"],
      [new LoginError("port_in_use", "SECRET-MESSAGE"), "port_in_use"],
      [new LoginError("sso_refused", "SECRET-MESSAGE"), "sso_refused"],
      [new LoginError("no_client_id", "SECRET-MESSAGE"), "no_client_id"],
      [new Error("SSO token request failed: HTTP 400 SECRET-MESSAGE"), "failed"],
      ["SECRET-MESSAGE", "failed"],
    ];
    const log = await captureLog(async () => {
      for (const [err, code] of cases) {
        assert.equal((await post(d)).status, 202);
        f.runs[f.runs.length - 1].reject(err);
        await settle();
        const body = (await get(d, "/api/login/status")).body;
        assert.equal(JSON.parse(body).state, "error");
        assert.equal(JSON.parse(body).error, code);
        assert.ok(!body.includes("SECRET"), body);
      }
    });
    assert.match(log, /login failed \(timeout\)/);
    assert.ok(!log.includes("SECRET"), log);
    assert.equal(f.runs.length, cases.length);
  });
});

test("login: a synchronous throw and a failing browser launch do not crash the server", async () => {
  await captureLog(async () => {
    const boom: LoginFn = () => {
      throw new Error("boom");
    };
    await withDashboard({ login: boom }, async (d) => {
      assert.equal((await post(d)).status, 202);
      await settle();
      assert.equal((await status(d)).error, "failed");
    });
    const f = fakeLogin();
    const openUrl = () => {
      throw new Error(SECRET_URL);
    };
    await withDashboard({ login: f.login, openUrl }, async (d) => {
      assert.equal((await post(d)).status, 202);
      assert.equal((await status(d)).state, "pending");
    });
  });
});

test("login: a second request joins the one in progress and reopens its sign-in page", async () => {
  const f = fakeLogin();
  await withDashboard(f, async (d) => {
    const rs = await Promise.all([post(d, { body: JSON.stringify({ character_id: ANN.id }) }), post(d), post(d)]);
    const bodies = rs.map((r) => JSON.parse(r.body));
    assert.deepEqual(rs.map((r) => r.status), [202, 202, 202]);
    assert.equal(f.runs.length, 1, "one login");
    assert.equal(bodies.filter((b) => b.joined).length, 2);
    assert.equal(new Set(bodies.map((b) => b.attempt)).size, 1);
    assert.deepEqual(f.opened, [SECRET_URL, SECRET_URL, SECRET_URL]);
  });
});

test("login: nothing secret in any response or log", async () => {
  const f = fakeLogin();
  await withDashboard(f, async (d) => {
    const bodies: string[] = [];
    let csrf = "";
    const log = await captureLog(async () => {
      bodies.push((await post(d)).body, (await post(d)).body);
      bodies.push((await get(d, "/api/login/status")).body);
      f.runs[0].resolve({ ...ANN_FULL, refresh_token: "SECRET-TOKEN" } as CharacterRecord);
      await settle();
      const last = (await get(d, "/api/login/status")).body;
      csrf = JSON.parse(last).csrf_token;
      bodies.push(last, (await get(d, "/api/summary")).body);
    });
    for (const b of bodies) {
      assert.ok(!b.includes("SECRET"), b);
      assert.ok(!b.includes("login.example"), b);
      assert.ok(!b.includes("fake-token"), b);
    }
    assert.ok(csrf.length >= 43);
    assert.ok(!log.includes("SECRET") && !log.includes(csrf), log);
  });
  const other = fakeLogin();
  await withDashboard(other, async (a) => {
    await withDashboard(other, async (b) => {
      assert.notEqual((await status(a)).csrf_token, (await status(b)).csrf_token, "token is per server");
    });
  });
});

test("login security: Host, Origin, CSRF token, content type, body, method", async () => {
  const f = fakeLogin();
  await withDashboard(f, async (d) => {
    const own = `http://127.0.0.1:${d.port}`;
    for (const host of ["evil.example.com", `evil.example.com:${d.port}`, "127.0.0.1", `127.0.0.1:${d.port + 1}`]) {
      const r = await post(d, { host, headers: { Origin: `http://${host}` } });
      assert.equal(r.status, 403, host);
    }
    for (const origin of [undefined, "null", "", "https://evil.example.com", `https://127.0.0.1:${d.port}`, `http://127.0.0.1:${d.port + 1}`, "http://127.0.0.1", `${own}/`, `${own}.evil.example.com`, `http://localhost:${d.port}`]) {
      const r = await post(d, { headers: { Origin: origin } });
      assert.equal(r.status, 403, String(origin));
      assert.equal(r.headers["access-control-allow-origin"], undefined);
    }
    const { csrf_token: good } = await status(d);
    for (const token of [undefined, "", "wrong", good.slice(0, -1), `${good}x`, "A".repeat(good.length)]) {
      assert.equal((await post(d, { headers: { "X-Eve-Wingman-Csrf": token } })).status, 403, String(token));
    }
    assert.equal((await post(d, { path: `/api/login?csrf_token=${good}`, headers: { "X-Eve-Wingman-Csrf": undefined } })).status, 403, "token only from the header");
    for (const type of [undefined, "text/plain", "application/x-www-form-urlencoded", "application/jsonp"]) {
      assert.equal((await post(d, { headers: { "Content-Type": type } })).status, 415, String(type));
    }
    assert.equal((await post(d, { body: "x".repeat(5000) })).status, 413);
    assert.equal((await post(d, { body: "{" })).status, 400);
    for (const id of [1, "3001", null, {}]) assert.equal((await post(d, { body: JSON.stringify({ character_id: id }) })).status, 400, String(id));

    for (const method of ["GET", "HEAD", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
      const r = await get(d, "/api/login", { method });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.allow, "POST");
      assert.equal(r.headers["access-control-allow-origin"], undefined);
      assert.equal(r.headers["access-control-allow-headers"], undefined);
    }
    for (const p of ["/", "/api/summary", "/api/health", "/api/login/status", "/api/login/", "/app.js"]) {
      const r = await post(d, { path: p });
      assert.equal(r.status, 405, p);
      assert.equal(r.headers.allow, "GET, HEAD");
    }
    assert.equal(f.runs.length, 0, "no rejected request started a login");
    assert.equal((await status(d)).state, "idle");

    const page = await get(d, "/");
    assert.equal(page.headers["x-frame-options"], "DENY");
    assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'none'/);

    const viaLocalhost = await post(d, { host: `localhost:${d.port}`, headers: { Origin: `http://localhost:${d.port}` } });
    assert.equal(viaLocalhost.status, 202, "localhost with its own Origin works");
  });
  await withDashboard({}, async (d) => {
    assert.equal((await post(d)).status, 501, "no login implementation");
  });
});

test("binding: only 127.0.0.1", async () => {
  const fake = fakeContext(handler, [ANN]);
  await assert.rejects(startDashboard({ ctx: fake.ctx, port: 0, webDir, host: "0.0.0.0" as any }), /127\.0\.0\.1/);
  const d = await startDashboard({ ctx: fake.ctx, port: 0, webDir });
  try {
    const addr = d.server.address() as { address: string };
    assert.equal(addr.address, "127.0.0.1");
    assert.equal(d.url, `http://127.0.0.1:${d.port}/`);
  } finally {
    await d.close();
  }
});

test("pi profile: only PI sections are fetched, and only the PI scope can be missing", async () => {
  const PI = "esi-planets.manage_planets.v1";
  const chars = [character(3003, "Cat Cole", [PI]), character(3004, "Dan Dole", [])];
  const fake = fakeContext(handler, chars);
  const f = fakeLogin();
  const d = await startDashboard({ ctx: fake.ctx, port: 0, webDir, profile: async () => "pi", ...f });
  try {
    const s = JSON.parse((await get(d, "/api/summary")).body);
    assert.equal(s.profile, "pi");
    assert.deepEqual(
      Object.keys(s).sort(),
      ["generated_at", "generated_at_local", "logins", "pi", "pi_commitment", "pi_forecast", "pi_storage", "profile", "timezone"],
    );
    assert.deepEqual(s.logins.characters.map((c: { missing_scopes: string[] }) => c.missing_scopes), [[], [PI]]);
    assert.deepEqual(fake.calls.filter((c) => /wallet|skillqueue|industry|mining|clones|blueprints|orders|assets|contracts|notifications|killmails/.test(c.path)), []);

    await post(d);
    await settle();
    f.runs[0].resolve(chars[0]);
    await settle();
    assert.deepEqual((await status(d)).missing_scopes, []);
  } finally {
    await d.close();
  }
});

test("full profile: the summary says so and keeps every section", async () => {
  await withDashboard({}, async (d) => {
    const s = JSON.parse((await get(d, "/api/summary")).body);
    assert.equal(s.profile, "full");
    for (const name of Object.keys(SECTIONS)) assert.ok(name in s, name);
  });
});

test("/api/blueprint-cost: one computation per basis, cached, own timestamp, no-store", async () => {
  let clock = 1_000_000;
  const seen: string[] = [];
  const blueprintCost = async (_ctx: unknown, basis: string) => {
    seen.push(basis);
    return { basis, blueprints: [{ blueprint: "Rifter Blueprint" }] };
  };
  await withDashboard({ now: () => clock, blueprintCost, costTtlMs: 1000 }, async (d, { calls }) => {
    const [a, b] = await Promise.all([get(d, "/api/blueprint-cost"), get(d, "/api/blueprint-cost?basis=sell")]);
    assert.equal(a.status, 200);
    assert.equal(a.headers["cache-control"], "no-store");
    assert.equal(b.body, a.body, "concurrent requests share one computation; the default basis is sell");
    const body = JSON.parse(a.body);
    assert.equal(body.basis, "sell");
    assert.deepEqual(body.blueprints, [{ blueprint: "Rifter Blueprint" }]);
    assert.ok(!Number.isNaN(Date.parse(body.generated_at)) && typeof body.generated_at_local === "string");
    assert.equal(JSON.parse((await get(d, "/api/blueprint-cost?basis=buy")).body).basis, "buy");
    clock += 999;
    await get(d, "/api/blueprint-cost?basis=sell");
    assert.deepEqual(seen, ["sell", "buy"], "cached within the TTL");
    clock += 2;
    await get(d, "/api/blueprint-cost?basis=sell");
    assert.deepEqual(seen, ["sell", "buy", "sell"], "recomputed after the TTL");
    assert.equal(calls.length, 0, "the summary was not built");
  });
});

test("/api/blueprint-cost: bad basis is 400, a failure is 500 without the message and is not cached", async () => {
  let fail = true;
  const blueprintCost = async () => {
    if (fail) throw new Error("secret detail");
    return { ok: true };
  };
  await withDashboard({ blueprintCost }, async (d) => {
    assert.equal((await get(d, "/api/blueprint-cost?basis=best")).status, 400);
    const bad = await get(d, "/api/blueprint-cost");
    assert.equal(bad.status, 500);
    assert.deepEqual(JSON.parse(bad.body), { error: "Blueprint cost failed" });
    fail = false;
    const good = await get(d, "/api/blueprint-cost");
    assert.equal(good.status, 200);
    assert.equal(JSON.parse(good.body).ok, true);
    assert.equal((await get(d, "/api/blueprint-cost", { method: "POST" })).status, 405);
  });
});

test("/api/blueprint-cost: not offered in the pi profile", async () => {
  let ran = 0;
  await withDashboard({ profile: async () => "pi", blueprintCost: async () => ({ n: ++ran }) }, async (d) => {
    assert.equal((await get(d, "/api/blueprint-cost")).status, 404);
    assert.equal(ran, 0);
  });
});

test("/api/market: passes the list on, adds a timestamp, no-store", async () => {
  const seen: string[] = [];
  const market = async (_ctx: unknown, text: string) => {
    seen.push(text);
    return { items: [{ item: "Tritanium" }], unresolved: [] };
  };
  await withDashboard({ market }, async (d, { calls }) => {
    const r = await get(d, `/api/market?q=${encodeURIComponent("Tritanium\t1,000  \r\n\n  \nRifter x2\n")}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.deepEqual(seen, ["Tritanium\t1,000\nRifter x2"], "blank lines dropped, tabs kept");
    const body = JSON.parse(r.body);
    assert.deepEqual(body.items, [{ item: "Tritanium" }]);
    assert.ok(!Number.isNaN(Date.parse(body.generated_at)) && typeof body.generated_at_local === "string");
    assert.equal(calls.length, 0, "the summary was not built");
  });
});

test("/api/market: bad input is 400, a failure is 500 without the message, POST is 405", async () => {
  let ran = 0;
  const market = async () => {
    ran++;
    throw new Error("secret detail");
  };
  await withDashboard({ market }, async (d) => {
    for (const q of ["", "?q=", `?q=${encodeURIComponent(" \n ")}`, `?q=${encodeURIComponent("a\n".repeat(MARKET_MAX_LINES + 1))}`, `?q=${"a".repeat(MARKET_MAX_CHARS + 1)}`]) {
      assert.equal((await get(d, `/api/market${q}`)).status, 400, q.slice(0, 20));
    }
    assert.equal(ran, 0);
    const bad = await get(d, "/api/market?q=Tritanium");
    assert.equal(bad.status, 500);
    assert.deepEqual(JSON.parse(bad.body), { error: "Market lookup failed" });
    assert.equal((await get(d, "/api/market?q=Tritanium", { method: "POST" })).status, 405);
  });
});

test("/api/radar: one scan shared and cached, own timestamp; a failure is 500 with its message and not cached", async () => {
  let clock = 1_000_000;
  let runs = 0;
  let fail = false;
  const radar = async () => {
    runs++;
    if (fail) throw new Error("EVE chat log folder not found");
    return { positions: [{ character: "Ann Able", system: "Ussad" }], kills: [], run: runs };
  };
  await withDashboard({ now: () => clock, radar, radarTtlMs: 1000 }, async (d, { calls }) => {
    const [a, b] = await Promise.all([get(d, "/api/radar"), get(d, "/api/radar")]);
    assert.equal(a.status, 200);
    assert.equal(a.headers["cache-control"], "no-store");
    assert.equal(b.body, a.body, "concurrent requests share one scan");
    const body = JSON.parse(a.body);
    assert.deepEqual(body.positions, [{ character: "Ann Able", system: "Ussad" }]);
    assert.ok(!Number.isNaN(Date.parse(body.generated_at)) && typeof body.generated_at_local === "string");
    clock += 999;
    assert.equal(JSON.parse((await get(d, "/api/radar")).body).run, 1, "cached within the TTL");
    clock += 2;
    assert.equal(JSON.parse((await get(d, "/api/radar")).body).run, 2, "scanned again after the TTL");

    fail = true;
    clock += 2000;
    const bad = await get(d, "/api/radar");
    assert.equal(bad.status, 500);
    assert.equal(JSON.parse(bad.body).error, "EVE chat log folder not found");
    fail = false;
    assert.equal((await get(d, "/api/radar")).status, 200, "the failure was not cached");
    assert.equal((await get(d, "/api/radar", { method: "POST" })).status, 405);
    assert.equal(calls.length, 0, "the summary was not built and ESI was not asked");
  });
});

test("/api/radar: not offered in the pi profile", async () => {
  let ran = 0;
  await withDashboard({ profile: async () => "pi", radar: async () => ({ n: ++ran }) }, async (d) => {
    assert.equal((await get(d, "/api/radar")).status, 404);
    assert.equal(ran, 0);
  });
});

test("/api/market: not offered in the pi profile", async () => {
  let ran = 0;
  await withDashboard({ profile: async () => "pi", market: async () => ({ n: ++ran }) }, async (d) => {
    assert.equal((await get(d, "/api/market?q=Tritanium")).status, 404);
    assert.equal(ran, 0);
  });
});

test("/api/radar/watch: changes the list, drops the cached scan, reports a refusal with its message", async () => {
  let list = ["Old Corp"];
  let scans = 0;
  const edits: unknown[] = [];
  const radarWatch = async (_ctx: unknown, edit: { add?: string; remove?: string }) => {
    edits.push(edit);
    if (edit.add === "Nobody") throw new Error('no alliance, corporation or character named "Nobody" (the name must be exact)');
    list = [...list.filter((n) => n !== edit.remove), ...(edit.add ? [edit.add] : [])];
    return list;
  };
  await withDashboard({ radarWatch, radar: async () => ({ scan: ++scans }) }, async (d) => {
    const watch = (body: unknown) => post(d, { path: "/api/radar/watch", body: JSON.stringify(body) });
    assert.equal(JSON.parse((await get(d, "/api/radar")).body).scan, 1);
    const ok = await watch({ add: "  New Pilot " });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(ok.body), { watch: ["Old Corp", "New Pilot"] });
    assert.deepEqual(edits, [{ add: "New Pilot", remove: undefined }], "the name is trimmed");
    assert.equal(JSON.parse((await get(d, "/api/radar")).body).scan, 2, "the cached scan was dropped");
    assert.deepEqual(JSON.parse((await watch({ remove: "Old Corp" })).body), { watch: ["New Pilot"] });

    const log = await captureLog(async () => {
      const bad = await watch({ add: "Nobody" });
      assert.equal(bad.status, 400);
      assert.match(JSON.parse(bad.body).error, /named "Nobody"/);
    });
    assert.match(log, /watch list change failed/);
    const before = edits.length;
    for (const body of [{}, { add: "" }, { add: 5 }, { remove: ["x"] }, { add: "x".repeat(101) }, { add: "Fine", remove: " " }]) {
      assert.equal((await watch(body)).status, 400, JSON.stringify(body));
    }
    assert.equal(edits.length, before, "no bad request reached the list");
  });
});

test("/api/radar/watch security: Origin, CSRF token, content type, method, pi profile", async () => {
  let ran = 0;
  const radarWatch = async () => [String(++ran)];
  await withDashboard({ radarWatch }, async (d) => {
    const p = "/api/radar/watch";
    const body = JSON.stringify({ add: "Someone" });
    assert.equal((await post(d, { path: p, body, headers: { Origin: "https://evil.example.com" } })).status, 403);
    assert.equal((await post(d, { path: p, body, headers: { Origin: undefined } })).status, 403);
    assert.equal((await post(d, { path: p, body, headers: { "X-Eve-Wingman-Csrf": "wrong" } })).status, 403);
    assert.equal((await post(d, { path: p, body, headers: { "X-Eve-Wingman-Csrf": undefined } })).status, 403);
    assert.equal((await post(d, { path: p, body, headers: { "Content-Type": "text/plain" } })).status, 415);
    assert.equal((await post(d, { path: p, body, host: "evil.example.com" })).status, 403);
    assert.equal((await post(d, { path: p, body: "{" })).status, 400);
    assert.equal((await post(d, { path: p, body: "x".repeat(5000) })).status, 413);
    for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
      const r = await get(d, p, { method });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.allow, "POST");
    }
    assert.equal(ran, 0, "no rejected request changed the list");
    assert.equal((await post(d, { path: p, body })).status, 200);
  });
  await withDashboard({ radarWatch, profile: async () => "pi" }, async (d) => {
    assert.equal((await post(d, { path: "/api/radar/watch", body: JSON.stringify({ add: "Someone" }) })).status, 404);
    assert.equal(ran, 1);
  });
});

test("/api/intel: passes kind and name on, adds a timestamp; bad input is 400, a failure is 500 with its message", async () => {
  const asked: unknown[] = [];
  const intel = async (_ctx: unknown, kind: string, q: string) => {
    asked.push([kind, q]);
    if (q === "Nobody") throw new Error('No character, corporation or alliance named "Nobody" (the name must be exact).');
    return { name: q };
  };
  await withDashboard({ intel }, async (d, { calls }) => {
    const a = await get(d, `/api/intel?q=${encodeURIComponent(" Some Pilot ")}`);
    assert.equal(a.status, 200);
    assert.equal(a.headers["cache-control"], "no-store");
    const body = JSON.parse(a.body);
    assert.deepEqual([body.lookup, body.name], ["entity", "Some Pilot"]);
    assert.ok(!Number.isNaN(Date.parse(body.generated_at)) && typeof body.generated_at_local === "string");
    assert.equal(JSON.parse((await get(d, "/api/intel?kind=system&q=Ibash")).body).lookup, "system");
    assert.deepEqual(asked, [["entity", "Some Pilot"], ["system", "Ibash"]]);
    for (const p of ["/api/intel", "/api/intel?q=", "/api/intel?q=%20", `/api/intel?q=${"x".repeat(101)}`, "/api/intel?kind=route&q=Jita"]) {
      assert.equal((await get(d, p)).status, 400, p);
    }
    assert.equal(asked.length, 2);
    const log = await captureLog(async () => {
      const bad = await get(d, "/api/intel?q=Nobody");
      assert.equal(bad.status, 500);
      assert.match(JSON.parse(bad.body).error, /named "Nobody"/);
    });
    assert.match(log, /intel lookup failed/);
    assert.equal((await get(d, "/api/intel?q=x", { method: "POST" })).status, 405);
    assert.equal(calls.length, 0, "the summary was not built");
  });
  await withDashboard({ intel, profile: async () => "pi" }, async (d) => {
    assert.equal((await get(d, "/api/intel?q=Some%20Pilot")).status, 404);
    assert.equal(asked.length, 3);
  });
});
