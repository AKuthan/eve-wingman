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
import { type Dashboard, SECTIONS, resolveStatic, startDashboard } from "../dashboard.js";
import { localTimeZone } from "../time.js";
import { type FakeRequest, type FakeReply, character, fakeContext, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [
  "esi-planets.manage_planets.v1",
  "esi-skills.read_skillqueue.v1",
  "esi-wallet.read_character_wallet.v1",
  "esi-industry.read_character_jobs.v1",
  "esi-clones.read_clones.v1",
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
      return { body: [] };
  }
  return undefined;
};

// Temporary web/ folder with a file just outside it (top-level await: Node 18.12 has no root before/after hooks).
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "eve-wingman-dash-"));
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
    assert.deepEqual(Object.keys(s).sort(), ["clones", "generated_at", "generated_at_local", "industry", "pi", "pi_storage", "skill_queue", "timezone", "wallet", "wallet_activity"]);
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
    assert.equal(s.wallet.characters[0].balance, 1234.5);
    assert.ok(s.wallet.characters[1].error, "per-character error kept inside the section");
    assert.equal(s.wallet.total, 1234.5);
    assert.equal(s.wallet_activity.characters[0].net, 0);
    assert.ok(s.wallet_activity.characters[1].error);
    assert.deepEqual(s.clones.characters.map((c: any) => [c.character, c.jump_available]), [
      [ANN.name, true],
      [BEN.name, true],
    ]);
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
    for (const k of ["pi", "pi_storage", "skill_queue", "industry", "wallet", "wallet_activity", "clones"]) assert.match(s[k].error, /No characters logged in/, k);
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
  const sections = { pi: slow, pi_storage: async () => ({}), skill_queue: async () => ({}), industry: async () => ({}), wallet: async () => ({}), wallet_activity: async () => ({}), clones: async () => ({}) };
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
