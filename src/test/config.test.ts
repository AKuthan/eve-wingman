/**
 * Fixture tests for config folder resolution (src/config.ts resolveConfigDir):
 * MSIX package copies vs the real %APPDATA%, conflicts, EVE_WINGMAN_CONFIG_DIR.
 * Uses temp folders and a fake env; never touches the real config.
 */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type AppConfig, PROFILE_SCOPES, SCOPES, droppedScopes, missingScopes, resolveConfigDir, resolveProfile } from "../config.js";
import { physicalConfigDir } from "../notifyTask.js";
import { requireScope } from "../tools.js";
import { character } from "./fake.js";

async function fixture(fn: (f: { root: string; env: NodeJS.ProcessEnv; real: string; pkg: (name: string) => string }) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ew-config-"));
  try {
    const appdata = path.join(root, "Roaming");
    const local = path.join(root, "Local");
    await fs.mkdir(path.join(local, "Packages"), { recursive: true });
    await fn({
      root,
      env: { APPDATA: appdata, LOCALAPPDATA: local },
      real: path.join(appdata, "eve-wingman"),
      pkg: (name) => path.join(local, "Packages", name, "LocalCache", "Roaming", "eve-wingman"),
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function writeConfig(dir: string, body: string) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "config.json"), body);
}

const win = (env: NodeJS.ProcessEnv) => resolveConfigDir({ env, platform: "win32", homedir: "C:\\Users\\nobody" });

test("nothing anywhere: default %APPDATA% folder, no warning", async () => {
  await fixture(async ({ env, real }) => {
    const r = win(env);
    assert.equal(r.dir, real);
    assert.equal(r.source, "default");
    assert.deepEqual(r.others, []);
    assert.equal(r.warning, undefined);
  });
});

test("only %APPDATA% config: use it", async () => {
  await fixture(async ({ env, real, pkg }) => {
    await writeConfig(real, '{"characters":[]}');
    await fs.mkdir(pkg("Other_1"), { recursive: true }); // package folder without config.json is ignored
    const r = win(env);
    assert.equal(r.dir, real);
    assert.equal(r.source, "default");
    assert.deepEqual(r.packageDirs, []);
    assert.equal(r.warning, undefined);
  });
});

test("outside the package: no %APPDATA% config, exactly one package copy -> use the package copy", async () => {
  await fixture(async ({ env, pkg }) => {
    await writeConfig(pkg("Claude_abc"), '{"characters":[1]}');
    const r = win(env);
    assert.equal(r.dir, pkg("Claude_abc"));
    assert.equal(r.source, "package");
    assert.deepEqual(r.others, []);
    assert.equal(r.warning, undefined);
  });
});

test("inside the package view: %APPDATA% config equals a package copy -> that package copy", async () => {
  await fixture(async ({ env, real, pkg }) => {
    await writeConfig(real, '{"characters":[1]}');
    await writeConfig(pkg("Claude_abc"), '{"characters":[1]}');
    await writeConfig(pkg("Other_1"), '{"characters":[]}');
    const r = win(env);
    assert.equal(r.dir, pkg("Claude_abc"));
    assert.equal(r.source, "package");
    assert.equal(r.warning, undefined);
    assert.deepEqual(r.others.sort(), [real, pkg("Other_1")].sort());
    assert.deepEqual(r.identical, [real], "the %APPDATA% view is flagged as identical, the other package is not");
  });
});

test("both exist and differ: package copy is used, with a clear warning naming both", async () => {
  await fixture(async ({ env, real, pkg }) => {
    await writeConfig(real, '{"characters":[{"id":2}]}');
    await writeConfig(pkg("Claude_abc"), '{"characters":[{"id":1}]}');
    const r = win(env);
    assert.equal(r.dir, pkg("Claude_abc"));
    assert.deepEqual(r.others, [real]);
    assert.deepEqual(r.identical, []);
    assert.ok(r.warning, "a conflict must warn");
    assert.match(r.warning!, /conflict/i);
    assert.ok(r.warning!.includes(path.join(real, "config.json")), r.warning);
    assert.ok(r.warning!.includes(path.join(pkg("Claude_abc"), "config.json")), r.warning);
    assert.match(r.warning!, /EVE_WINGMAN_CONFIG_DIR/);
  });
});

test("differing %APPDATA% copy and several package copies: keep %APPDATA%, warn", async () => {
  await fixture(async ({ env, real, pkg }) => {
    await writeConfig(real, '{"characters":[3]}');
    await writeConfig(pkg("A_1"), '{"characters":[1]}');
    await writeConfig(pkg("B_2"), '{"characters":[2]}');
    const r = win(env);
    assert.equal(r.dir, real);
    assert.ok(r.warning);
    assert.deepEqual(r.others, [pkg("A_1"), pkg("B_2")]);
  });
});

test("no %APPDATA% config and several package copies: do not pick one silently", async () => {
  await fixture(async ({ env, real, pkg }) => {
    await writeConfig(pkg("A_1"), '{"characters":[1]}');
    await writeConfig(pkg("B_2"), '{"characters":[2]}');
    const r = win(env);
    assert.equal(r.dir, real);
    assert.ok(r.warning);
    assert.match(r.warning!, /Several MSIX package copies/);
  });
});

test("EVE_WINGMAN_CONFIG_DIR always wins, even over a conflict", async () => {
  await fixture(async ({ env, root, real, pkg }) => {
    await writeConfig(real, '{"characters":[2]}');
    await writeConfig(pkg("Claude_abc"), '{"characters":[1]}');
    const explicit = path.join(root, "explicit");
    const r = win({ ...env, EVE_WINGMAN_CONFIG_DIR: explicit });
    assert.equal(r.dir, explicit);
    assert.equal(r.source, "env");
    assert.equal(r.warning, undefined);
  });
});

test("missing LOCALAPPDATA or Packages folder: plain %APPDATA%", async () => {
  await fixture(async ({ env, root, real }) => {
    assert.equal(win({ APPDATA: env.APPDATA }).dir, real);
    assert.equal(win({ APPDATA: env.APPDATA, LOCALAPPDATA: path.join(root, "nope") }).dir, real);
  });
});

test("non-Windows platforms ignore package folders", async () => {
  await fixture(async ({ env, root, pkg }) => {
    await writeConfig(pkg("Claude_abc"), '{"characters":[1]}');
    const xdg = path.join(root, "xdg");
    const r = resolveConfigDir({ env: { ...env, XDG_CONFIG_HOME: xdg }, platform: "linux", homedir: root });
    assert.equal(r.dir, path.join(xdg, "eve-wingman"));
    const mac = resolveConfigDir({ env, platform: "darwin", homedir: root });
    assert.equal(mac.dir, path.join(root, "Library", "Application Support", "eve-wingman"));
  });
});

test("physicalConfigDir delegates to the same resolver", async () => {
  await fixture(async ({ env, pkg }) => {
    await writeConfig(pkg("Claude_abc"), '{"characters":[1]}');
    assert.equal(await physicalConfigDir(env), win(env).dir);
    assert.equal(await physicalConfigDir(env), pkg("Claude_abc"));
  });
});

const PI = "esi-planets.manage_planets.v1";
const WALLET = "esi-wallet.read_character_wallet.v1";

test("profile: new installations get pi, existing ones stay on full, a saved one wins", () => {
  const ann = character(1, "Ann", [PI]);
  assert.equal(resolveProfile({ characters: [] }), "pi");
  assert.equal(resolveProfile({ characters: [], clientId: "abc" }), "full");
  assert.equal(resolveProfile({ characters: [ann] }), "full");
  assert.equal(resolveProfile({ characters: [ann], clientId: "abc", profile: "pi" }), "pi");
  assert.equal(resolveProfile({ characters: [], profile: "full" }), "full");
  assert.throws(() => resolveProfile({ characters: [], profile: "all" } as unknown as AppConfig), /Unknown profile "all"/);
});

test("profile: pi asks for planets only, and missing scopes follow the profile", () => {
  assert.deepEqual([...PROFILE_SCOPES.pi], [PI]);
  assert.deepEqual([...PROFILE_SCOPES.full], [...SCOPES]);
  assert.deepEqual(missingScopes({ scopes: [PI] }, "pi"), []);
  assert.deepEqual(missingScopes({ scopes: [] }, "pi"), [PI]);
  assert.deepEqual(missingScopes({ scopes: [PI] }, "full"), SCOPES.filter((s) => s !== PI));
});

test("profile: a login must not silently drop access the profile did not ask for", () => {
  assert.deepEqual(droppedScopes({ scopes: [PI, WALLET] }, [PI], "pi"), [WALLET]);
  assert.deepEqual(droppedScopes(undefined, [PI], "pi"), [], "new character");
  assert.deepEqual(droppedScopes({ scopes: [PI] }, [PI], "pi"), []);
  assert.deepEqual(droppedScopes({ scopes: [PI, "esi-old.removed.v1"] }, [PI], "pi"), [], "scopes this version no longer uses");
  assert.deepEqual(droppedScopes({ scopes: [PI, WALLET] }, [PI], "full"), [], "asked for but not granted: reported as missing instead");
});

test("requireScope: a PI-only login is told about the profile, others are not", () => {
  assert.throws(() => requireScope(character(1, "Ann", [PI]), WALLET), /setup --profile full/);
  assert.throws(
    () => requireScope(character(1, "Ann", [PI, "esi-skills.read_skills.v1"]), WALLET),
    (err: Error) => /missing the .*wallet.* scope/.test(err.message) && !/profile/.test(err.message),
  );
  assert.throws(() => requireScope(character(1, "Ann", []), PI), (err: Error) => !/profile/.test(err.message));
});

test("cli setup: --profile, its default for new and existing installations, and bad values", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ew-setup-"));
  const file = path.join(dir, "config.json");
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  const setup = (...args: string[]) =>
    promisify(execFile)(process.execPath, [cli, "setup", ...args], { env: { ...process.env, EVE_WINGMAN_CONFIG_DIR: dir } });
  const saved = async () => JSON.parse(await fs.readFile(file, "utf8")) as AppConfig;
  try {
    await setup("--client-id", "abc");
    assert.equal((await saved()).profile, "pi", "saving a client ID does not turn a new installation into full");
    await setup("--profile", "full");
    assert.deepEqual(await saved(), { characters: [], profile: "full", clientId: "abc" });
    await setup("--client-id", "def");
    assert.deepEqual(await saved(), { characters: [], profile: "full", clientId: "def" }, "a saved profile is kept");

    await fs.writeFile(file, JSON.stringify({ clientId: "old", characters: [character(1, "Ann", [PI])] }));
    await setup("--client-id", "new");
    assert.equal((await saved()).profile, "full", "existing installation");

    const before = await fs.readFile(file, "utf8");
    await assert.rejects(setup("--profile", "everything"), /--profile must be pi or full/);
    await assert.rejects(setup("--profile"), /--profile must be pi or full/);
    await assert.rejects(setup(), /Usage:/);
    assert.equal(await fs.readFile(file, "utf8"), before, "nothing written on errors");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
