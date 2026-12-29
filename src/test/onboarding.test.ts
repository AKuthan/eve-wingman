/**
 * Fixture tests for the first-run guidance (src/onboarding.ts): status, client ID parsing, the built-in
 * client ID, the terminal wizard and the `setup` MCP tool. Uses a temp config folder, a fake login and
 * an in-memory MCP transport: no network, browser or credential store.
 */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LoginError } from "../auth.js";
import { type AppConfig, type CharacterRecord, PROFILE_SCOPES, SCOPES, clientIdSource, loadConfig, resolveClientId, resolveProfile, saveConfig } from "../config.js";
import { runsFromNpxCache } from "../notifyTask.js";
import { type OnboardingDeps, parseClientId, registerOnboardingTool, registrationSteps, runWizard, setupStatus } from "../onboarding.js";
import { character } from "./fake.js";

const ID = "0123456789abcdef0123456789abcdef";
const NO_ENV = { env: {} };
const pilot = (id: number, name: string, scopes: string[] = [...SCOPES]) => character(id, name, scopes);

/** Runs `fn` with an empty temp config folder and no EVE_CLIENT_ID. */
async function withConfigDir(fn: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ew-onboard-"));
  const saved = { dir: process.env.EVE_WINGMAN_CONFIG_DIR, id: process.env.EVE_CLIENT_ID };
  process.env.EVE_WINGMAN_CONFIG_DIR = dir;
  delete process.env.EVE_CLIENT_ID;
  try {
    await fn(dir);
  } finally {
    if (saved.dir === undefined) delete process.env.EVE_WINGMAN_CONFIG_DIR;
    else process.env.EVE_WINGMAN_CONFIG_DIR = saved.dir;
    if (saved.id !== undefined) process.env.EVE_CLIENT_ID = saved.id;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** A login that "succeeds": stores the character in the config like the real one. */
const fakeLogin = (c: CharacterRecord) => async () => {
  const cfg = await loadConfig();
  cfg.profile ??= resolveProfile(cfg);
  cfg.characters = cfg.characters.filter((x) => x.id !== c.id).concat(c);
  await saveConfig(cfg);
  return c;
};

test("parseClientId: 32 hex characters, trimmed; anything else is refused", () => {
  assert.equal(parseClientId(`  ${ID.toUpperCase()}\n`), ID);
  assert.equal(parseClientId(`"${ID}"`), ID);
  for (const bad of ["", "abc", ID + "0", ID.replace("0", "g"), "eve-wingman setup"]) assert.throws(() => parseClientId(bad), /Client ID/, bad);
});

test("client ID: EVE_CLIENT_ID, then the config, then the built-in one", () => {
  const cfg: AppConfig = { clientId: "from-config", characters: [] };
  assert.equal(resolveClientId(cfg, { env: { EVE_CLIENT_ID: "from-env" }, builtin: "built-in" }), "from-env");
  assert.equal(resolveClientId(cfg, { env: {}, builtin: "built-in" }), "from-config");
  assert.equal(resolveClientId({ characters: [] }, { env: {}, builtin: "built-in" }), "built-in");
  assert.equal(clientIdSource({ characters: [] }, { env: {}, builtin: "built-in" }), "builtin");
  assert.equal(clientIdSource({ characters: [] }, { env: {}, builtin: "" }), undefined);
  for (const blank of ["", "  ", "${user_config.client_id}"]) {
    assert.equal(resolveClientId(cfg, { env: { EVE_CLIENT_ID: blank }, builtin: "" }), "from-config", `EVE_CLIENT_ID "${blank}" counts as unset`);
  }
  assert.throws(() => resolveClientId({ characters: [] }, { env: {}, builtin: "" }), /not set up yet.*setup.*npx eve-wingman/s);
});

test("profile of a new installation: full on the built-in application, pi on an own one", () => {
  assert.equal(resolveProfile({ characters: [] }, { env: {}, builtin: ID }), "full");
  assert.equal(resolveProfile({ characters: [] }, { env: {}, builtin: "" }), "pi");
  assert.equal(resolveProfile({ characters: [] }, { env: { EVE_CLIENT_ID: ID }, builtin: ID }), "pi", "an own application may carry one scope only");
  assert.equal(resolveProfile({ characters: [], profile: "pi" }, { env: {}, builtin: ID }), "pi", "a saved choice wins");
});

test("setupStatus: each stage names the one next step", () => {
  const none = setupStatus({ characters: [] }, { ...NO_ENV, builtin: "" });
  assert.equal(none.ready, false);
  assert.equal(none.client_id, "missing");
  assert.equal(none.callback_url, "http://localhost:8642/callback");
  assert.match(none.next_step, /client_id/);
  assert.ok(none.create_application?.some((s) => s.includes("http://localhost:8642/callback")));
  assert.ok(none.create_application?.some((s) => s.includes(SCOPES[SCOPES.length - 1])), "every scope is listed unless pi was chosen");
  assert.match(none.next_step, /profile "pi"/);
  const piChosen = setupStatus({ characters: [], profile: "pi" }, { ...NO_ENV, builtin: "" });
  assert.ok(!piChosen.create_application?.some((s) => s.includes(SCOPES[SCOPES.length - 1])));
  assert.ok(piChosen.create_application?.some((s) => s.includes(PROFILE_SCOPES.pi[0])));

  const builtin = setupStatus({ characters: [] }, { ...NO_ENV, builtin: ID });
  assert.deepEqual([builtin.ready, builtin.client_id, builtin.profile, builtin.create_application], [false, "builtin", "full", undefined]);
  assert.match(builtin.next_step, /action "login"/);

  const own = setupStatus({ clientId: ID, callbackPort: 9000, profile: "full", characters: [] }, NO_ENV);
  assert.equal(own.callback_url, "http://localhost:9000/callback");
  assert.match(own.next_step, /action "login"/);

  const lacking = setupStatus({ clientId: ID, profile: "full", characters: [pilot(1, "Old Pilot", [SCOPES[0]]), pilot(2, "New Pilot")] }, NO_ENV);
  assert.equal(lacking.ready, true);
  assert.match(lacking.next_step, /Old Pilot lack/);
  assert.doesNotMatch(lacking.next_step, /New Pilot/);
  assert.equal(lacking.characters[0].missing_scopes.length, SCOPES.length - 1);

  const ready = setupStatus({ clientId: ID, profile: "full", characters: [pilot(2, "New Pilot")] }, NO_ENV);
  assert.equal(ready.ready, true);
  assert.match(ready.next_step, /^Ready/);
  assert.doesNotMatch(JSON.stringify(ready), new RegExp(ID), "the client ID itself is not echoed");
});

test("registrationSteps: the full profile lists every scope, the port is the configured one", () => {
  const full = registrationSteps("full", 9000).join("\n");
  for (const s of SCOPES) assert.ok(full.includes(s), s);
  assert.match(full, /http:\/\/localhost:9000\/callback/);
  assert.match(full, /not the Secret Key/);
});

test("runsFromNpxCache: only npx's download cache", () => {
  assert.equal(runsFromNpxCache("C:\\Users\\x\\AppData\\Local\\npm-cache\\_npx\\abc123\\node_modules\\eve-wingman\\dist\\cli.js"), true);
  assert.equal(runsFromNpxCache("/home/x/.npm/_npx/abc123/node_modules/eve-wingman/dist/cli.js"), true);
  assert.equal(runsFromNpxCache("C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\eve-wingman\\dist\\cli.js"), false);
});

test("wizard, first run: asks for the profile and client ID, logs in, opens the dashboard", async () => {
  await withConfigDir(async () => {
    const answers = ["", "", "not-an-id", ID, "n", "y"]; // profile, open page, bad ID, good ID, another character?, dashboard?
    const asked: string[] = [];
    const printed: string[] = [];
    const opened: string[] = [];
    let dashboards = 0;
    const started = await runWizard({
      ask: async (q) => (asked.push(q), answers.shift() ?? ""),
      print: (l) => printed.push(l),
      open: (u) => opened.push(u),
      login: fakeLogin(pilot(7, "Test Pilot")),
      dashboard: async () => void dashboards++,
      clientIdOptions: { builtin: "" },
    });
    assert.equal(started, true);
    assert.equal(dashboards, 1);
    assert.deepEqual(opened, ["https://developers.eveonline.com/applications"]);
    const cfg = await loadConfig();
    assert.deepEqual([cfg.clientId, cfg.profile, cfg.characters.map((c) => c.name)], [ID, "full", ["Test Pilot"]]);
    const out = printed.join("\n");
    assert.match(out, /http:\/\/localhost:8642\/callback/);
    assert.match(out, /That does not look like a Client ID/);
    assert.match(out, /Logged in Test Pilot/);
    assert.match(out, /npx.*-y eve-wingman/);
    assert.equal(answers.length, 0, "every prepared answer was asked for");
  });
});

test("wizard: PI-only choice is saved; a failed login can be retried or given up", async () => {
  await withConfigDir(async () => {
    const answers = ["2", "", ID, "n"]; // profile pi, open page, ID, try again? no
    const printed: string[] = [];
    let dashboards = 0;
    const started = await runWizard({
      ask: async () => answers.shift() ?? "",
      print: (l) => printed.push(l),
      open: () => {},
      login: async () => {
        throw new LoginError("timeout", "Timed out waiting for the SSO callback (5 minutes).");
      },
      dashboard: async () => void dashboards++,
      clientIdOptions: { builtin: "" },
    });
    assert.equal(started, false);
    assert.equal(dashboards, 0);
    assert.equal((await loadConfig()).profile, "pi");
    const out = printed.join("\n");
    assert.match(out, /manage planets/);
    assert.match(out, /Login failed: Timed out/);
    assert.match(out, /invalid scope/);
    assert.match(out, /No character is logged in yet/);
  });
});

test("wizard on a finished installation: no application step, straight to the dashboard", async () => {
  await withConfigDir(async () => {
    await saveConfig({ clientId: ID, profile: "full", characters: [pilot(7, "Test Pilot")] });
    const asked: string[] = [];
    let logins = 0;
    let dashboards = 0;
    const started = await runWizard({
      ask: async (q) => (asked.push(q), ""), // Enter everywhere: no more characters, yes to the dashboard
      print: () => {},
      open: () => assert.fail("no page should be opened"),
      login: async () => (logins++, pilot(8, "Other")),
      dashboard: async () => void dashboards++,
    });
    assert.deepEqual([started, logins, dashboards, asked.length], [true, 0, 1, 2]);
  });
});

async function withSetupTool(deps: OnboardingDeps, fn: (call: (args?: Record<string, unknown>) => Promise<any>) => Promise<void>) {
  await withConfigDir(async () => {
    const server = new McpServer({ name: "t", version: "0" });
    registerOnboardingTool(server, {} as never, deps);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      await fn(async (args = {}) => {
        const res = await client.callTool({ name: "setup", arguments: args });
        const text = (res.content as { text: string }[])[0].text;
        return res.isError ? { isError: true, text } : JSON.parse(text);
      });
    } finally {
      await client.close();
    }
  });
}

test("setup tool: status, saving the client ID, login in the background, result reported once", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const opened: string[] = [];
  const deps: OnboardingDeps = {
    login: async (open) => {
      open("https://login.eveonline.com/v2/oauth/authorize?state=SECRET");
      await gate;
      return fakeLogin(pilot(7, "Test Pilot"))();
    },
    open: (u) => opened.push(u),
  };
  await withSetupTool(deps, async (call) => {
    const first = await call();
    assert.equal(first.client_id, "missing");
    assert.ok(first.create_application.length > 3);

    const early = await call({ action: "login" });
    assert.equal(early.login.error, "no_client_id");
    assert.equal(opened.length, 0, "no browser without an application");

    assert.match((await call({ client_id: "nope" })).text, /does not look like a Client ID/);

    const saved = await call({ client_id: ID });
    assert.deepEqual([saved.client_id, saved.profile, saved.ready], ["config", "full", false]);
    assert.equal((await loadConfig()).clientId, ID);

    const pending = await call({ action: "login" });
    assert.equal(pending.login.state, "pending");
    assert.equal(opened.length, 1);
    assert.doesNotMatch(JSON.stringify(pending), /SECRET|authorize/, "the sign-in URL never reaches the model");
    assert.equal((await call({ action: "login" })).login.state, "pending", "a second request joins the first");
    assert.equal(opened.length, 1);

    release();
    let done = await call();
    for (let i = 0; i < 100 && done.login?.state === "pending"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      done = await call();
    }
    assert.deepEqual(done.login, { state: "success", character: "Test Pilot", missing_scopes: [] });
    assert.equal(done.ready, true);
    assert.equal((await call()).login, undefined, "reported once");
  });
});

test("setup tool: a failed login reports a fixed code and hint, not the raw message", async () => {
  const deps: OnboardingDeps = {
    login: async () => {
      throw new LoginError("sso_refused", "SSO returned no code: raw text from EVE");
    },
    open: () => {},
  };
  await withSetupTool(deps, async (call) => {
    await call({ client_id: ID });
    // The fake fails at once, so the answer to the login call may already carry the result.
    let res = await call({ action: "login" });
    for (let i = 0; i < 100 && res.login?.state === "pending"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      res = await call();
    }
    assert.equal(res.login.error, "sso_refused");
    assert.doesNotMatch(JSON.stringify(res), /raw text/);
  });
});

test("setup tool: dashboard is started once and opened; a busy port means it already runs", async () => {
  const opened: string[] = [];
  let starts = 0;
  const running: OnboardingDeps = {
    open: (u) => opened.push(u),
    startDashboard: (async () => (starts++, { url: "http://127.0.0.1:8643/", port: 8643, server: undefined, close: async () => {} })) as never,
  };
  await withSetupTool(running, async (call) => {
    assert.equal((await call({ action: "dashboard" })).dashboard.url, "http://127.0.0.1:8643/");
    await call({ action: "dashboard" });
    assert.deepEqual([starts, opened.length], [1, 2]);
  });
  const busy: OnboardingDeps = {
    open: (u) => opened.push(u),
    startDashboard: (async () => {
      throw Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
    }) as never,
  };
  await withSetupTool(busy, async (call) => {
    assert.equal((await call({ action: "dashboard" })).dashboard.url, "http://127.0.0.1:8643/");
    assert.equal(opened.length, 3);
  });
});
