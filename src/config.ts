import { promises as fs, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Non-secret configuration. Refresh tokens are NEVER stored here; they live in
 * the OS keychain (see tokenStore.ts). This file only remembers which
 * characters have logged in so we know which keychain entries to look up.
 */
export interface CharacterRecord {
  id: number;
  name: string;
  scopes: string[];
  addedAt: string;
}

export interface AppConfig {
  clientId?: string;
  callbackPort?: number;
  /** Which scopes a login asks for; see resolveProfile(). */
  profile?: Profile;
  characters: CharacterRecord[];
  /** Kill radar settings (`eve-wingman radar set`); see radar.ts. */
  radar?: {
    watch?: string[];
    keywords?: string[];
    jumps?: number;
    localKills?: boolean;
    chatlogs?: string;
  };
  /** Weekly delivery commitment (`eve-wingman commitment set`); see commitment.ts. */
  commitment?: {
    label?: string;
    /** Part of the buyer's name: only contracts with this party count as delivered. */
    to?: string;
    /** Characters whose stock and contracts are left out. */
    exclude?: string[];
    items: { item: string; quantity: number }[];
  };
}

export const APP_NAME = "eve-wingman";
export const APP_VERSION = "0.2.0";
export const DEFAULT_CALLBACK_PORT = 8642;
/**
 * Public client ID of a shared "EVE Wingman" EVE SSO application. The login uses PKCE, so there is no
 * client secret and this value is not one. While it is empty every installation registers its own
 * application; once the maintainer fills it in, nobody has to. EVE_CLIENT_ID and the config still win.
 * The application must carry every scope in SCOPES and the callback URL
 * http://localhost:8642/callback (DEFAULT_CALLBACK_PORT).
 */
export const DEFAULT_CLIENT_ID = "";
/** All read-only. Changing this list means every character must run `eve-wingman login` again. */
export const SCOPES = [
  "esi-planets.manage_planets.v1",
  "esi-skills.read_skills.v1",
  "esi-skills.read_skillqueue.v1",
  "esi-wallet.read_character_wallet.v1",
  "esi-markets.read_character_orders.v1",
  "esi-assets.read_assets.v1",
  "esi-industry.read_character_jobs.v1",
  "esi-universe.read_structures.v1",
  "esi-clones.read_clones.v1",
  "esi-clones.read_implants.v1",
  "esi-characters.read_loyalty.v1",
  "esi-characters.read_standings.v1",
  "esi-characters.read_blueprints.v1",
  "esi-mail.read_mail.v1",
  "esi-contracts.read_character_contracts.v1",
  "esi-characters.read_notifications.v1",
  "esi-killmails.read_killmails.v1",
  "esi-industry.read_character_mining.v1",
] as const;

export type Scope = (typeof SCOPES)[number];

/** pi: planets only; full: everything. */
export const PROFILES = ["pi", "full"] as const;
export type Profile = (typeof PROFILES)[number];

export const PROFILE_SCOPES: Record<Profile, readonly Scope[]> = {
  pi: ["esi-planets.manage_planets.v1"],
  full: SCOPES,
};

/**
 * The saved profile. Without one, an installation that already has a client ID or characters predates
 * profiles and stays on full; a new one with its own application gets pi, so nobody is asked for more
 * than they need.
 */
export function resolveProfile(cfg: AppConfig, opts: ClientIdOptions = {}): Profile {
  // The built-in application already carries every scope, so a new installation on it gets everything.
  if (cfg.profile === undefined) return cfg.clientId || cfg.characters.length || clientIdSource(cfg, opts) === "builtin" ? "full" : "pi";
  if (!PROFILES.includes(cfg.profile)) throw new Error(`Unknown profile "${cfg.profile}" in the config; expected ${PROFILES.join(" or ")}.`);
  return cfg.profile;
}

/** Scopes the profile asks for that the character's last login did not grant. */
export const missingScopes = (c: Pick<CharacterRecord, "scopes">, profile: Profile = "full"): Scope[] =>
  PROFILE_SCOPES[profile].filter((s) => !c.scopes.includes(s));

/**
 * Scopes a character has now and would lose to a new login only because the profile did not ask for them.
 * Saving such a login would silently take data away from tools that work today.
 */
export const droppedScopes = (existing: Pick<CharacterRecord, "scopes"> | undefined, granted: readonly string[], profile: Profile): Scope[] =>
  SCOPES.filter((s) => existing?.scopes.includes(s) && !granted.includes(s) && !PROFILE_SCOPES[profile].includes(s));

export interface ConfigDirOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homedir?: string;
}

export interface ConfigDirResolution {
  /** The physical folder to read and write. */
  dir: string;
  /**
   * env: EVE_WINGMAN_CONFIG_DIR; default: the platform's normal folder;
   * package: an MSIX redirect copy under %LOCALAPPDATA%\Packages\*\LocalCache\Roaming.
   */
  source: "env" | "default" | "package";
  /** The platform's normal folder (%APPDATA%\eve-wingman on Windows). */
  defaultDir: string;
  /** Every MSIX package copy that holds a config.json (Windows only). */
  packageDirs: string[];
  /** Folders holding a config.json that is NOT the one in use. */
  others: string[];
  /**
   * Subset of `others` whose config.json is byte-identical to the one in use.
   * Inside Claude Desktop, %APPDATA%\eve-wingman shows up here: it is the
   * virtualized view of the package copy, not a second file.
   */
  identical: string[];
  /** Set when copies conflict and a choice had to be made; also printed via console.error by configDir(). */
  warning?: string;
}

function defaultConfigDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  if (platform === "win32") return path.join(env.APPDATA ?? path.join(home, "AppData", "Roaming"), APP_NAME);
  if (platform === "darwin") return path.join(home, "Library", "Application Support", APP_NAME);
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, ".config"), APP_NAME);
}

const readOrUndefined = (file: string): Buffer | undefined => {
  try {
    return readFileSync(file);
  } catch {
    return undefined;
  }
};

/**
 * Picks the same physical config folder no matter which process asks.
 *
 * MSIX-packaged apps (Claude Desktop is one) see a virtualized %APPDATA%: their
 * writes land in %LOCALAPPDATA%\Packages\<package>\LocalCache\Roaming, and
 * their reads of %APPDATA% show that copy when it exists. A terminal sees only
 * the real %APPDATA%. So on Windows (unless EVE_WINGMAN_CONFIG_DIR is set):
 * - the config.json seen under %APPDATA% matches a package copy byte for byte
 *   (inside the package it IS that copy) -> use the package copy;
 * - nothing under %APPDATA% and exactly one package copy -> use it;
 * - %APPDATA% copy differs from the package copy -> warn; use the single
 *   package copy (it is what the server inside Claude reads), else %APPDATA%;
 * - otherwise -> %APPDATA%.
 */
export function resolveConfigDir(opts: ConfigDirOptions = {}): ConfigDirResolution {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const defaultDir = defaultConfigDir(env, platform, opts.homedir ?? os.homedir());
  if (env.EVE_WINGMAN_CONFIG_DIR) {
    return { dir: env.EVE_WINGMAN_CONFIG_DIR, source: "env", defaultDir, packageDirs: [], others: [], identical: [] };
  }
  const plain = (): ConfigDirResolution => ({ dir: defaultDir, source: "default", defaultDir, packageDirs: [], others: [], identical: [] });
  if (platform !== "win32" || !env.APPDATA || !env.LOCALAPPDATA) return plain();
  const rel = path.relative(env.APPDATA, defaultDir);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return plain();

  const packages = path.join(env.LOCALAPPDATA, "Packages");
  let entries: string[] = [];
  try {
    entries = readdirSync(packages).sort();
  } catch {
    /* no Packages folder */
  }
  const copies: { dir: string; bytes: Buffer }[] = [];
  for (const pkg of entries) {
    const dir = path.join(packages, pkg, "LocalCache", "Roaming", rel);
    const bytes = readOrUndefined(path.join(dir, "config.json"));
    if (bytes) copies.push({ dir, bytes });
  }
  const packageDirs = copies.map((c) => c.dir);
  const seen = readOrUndefined(path.join(defaultDir, "config.json"));
  const all = [...(seen ? [{ dir: defaultDir, bytes: seen }] : []), ...copies];
  const result = (dir: string, source: ConfigDirResolution["source"], warning?: string): ConfigDirResolution => {
    const inUse = all.find((c) => c.dir === dir)?.bytes;
    const others = all.filter((c) => c.dir !== dir);
    return {
      dir,
      source,
      defaultDir,
      packageDirs,
      others: others.map((c) => c.dir),
      identical: others.filter((c) => inUse && c.bytes.equals(inUse)).map((c) => c.dir),
      ...(warning ? { warning } : {}),
    };
  };

  if (seen) {
    const match = copies.find((c) => c.bytes.equals(seen));
    // Identical bytes: inside the package this is the copy we see; outside, both are the same anyway.
    if (match) return result(match.dir, "package");
    if (!copies.length) return result(defaultDir, "default");
    const chosen = copies.length === 1 ? copies[0].dir : defaultDir;
    return result(
      chosen,
      chosen === defaultDir ? "default" : "package",
      `[${APP_NAME}] Config conflict: ${path.join(defaultDir, "config.json")} differs from ${packageDirs
        .map((d) => path.join(d, "config.json"))
        .join(", ")}. ` +
        `Claude Desktop (MSIX) only sees its package copy, a terminal only sees %APPDATA%. Using ${chosen}. ` +
        `Merge the copies into one folder and delete the other, or set EVE_WINGMAN_CONFIG_DIR. Run \`eve-wingman doctor\` for details.`,
    );
  }
  if (copies.length === 1) return result(copies[0].dir, "package");
  if (copies.length > 1) {
    return result(
      defaultDir,
      "default",
      `[${APP_NAME}] Several MSIX package copies of the config exist (${packageDirs.join(", ")}) and none in ${defaultDir}; ` +
        `not picking one. Using ${defaultDir}. Set EVE_WINGMAN_CONFIG_DIR to the right folder. Run \`eve-wingman doctor\` for details.`,
    );
  }
  return result(defaultDir, "default");
}

let cached: { key: string; res: ConfigDirResolution } | undefined;

/** resolveConfigDir() for this process, cached; prints any conflict warning once to stderr. */
export function configResolution(): ConfigDirResolution {
  const e = process.env;
  const key = [e.EVE_WINGMAN_CONFIG_DIR, e.APPDATA, e.LOCALAPPDATA, e.XDG_CONFIG_HOME].join("\0");
  if (cached?.key !== key) {
    const res = resolveConfigDir();
    if (res.warning) console.error(res.warning);
    cached = { key, res };
  }
  return cached.res;
}

export function configDir(): string {
  return configResolution().dir;
}

const configFile = () => path.join(configDir(), "config.json");

export async function loadConfig(): Promise<AppConfig> {
  try {
    const raw = JSON.parse(await fs.readFile(configFile(), "utf8")) as Partial<AppConfig>;
    return { ...raw, characters: raw.characters ?? [] };
  } catch (err: any) {
    if (err?.code === "ENOENT") return { characters: [] };
    throw err;
  }
}

export async function saveConfig(cfg: AppConfig): Promise<void> {
  await fs.mkdir(configDir(), { recursive: true });
  const tmp = configFile() + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  await fs.rename(tmp, configFile());
}

export interface ClientIdOptions {
  env?: NodeJS.ProcessEnv;
  /** Stands in for DEFAULT_CLIENT_ID (tests). */
  builtin?: string;
}

export type ClientIdSource = "env" | "config" | "builtin";

/**
 * EVE_CLIENT_ID, unless it is empty or an unfilled "${user_config.client_id}" placeholder: the Claude
 * Desktop bundle passes its optional setting through this variable.
 */
const envClientId = (env: NodeJS.ProcessEnv): string | undefined => {
  const id = env.EVE_CLIENT_ID?.trim();
  return id && !id.startsWith("${") ? id : undefined;
};

/** Where the client ID comes from; undefined when there is none. */
export function clientIdSource(cfg: AppConfig, opts: ClientIdOptions = {}): ClientIdSource | undefined {
  if (envClientId(opts.env ?? process.env)) return "env";
  if (cfg.clientId) return "config";
  return (opts.builtin ?? DEFAULT_CLIENT_ID) ? "builtin" : undefined;
}

export function resolveClientId(cfg: AppConfig, opts: ClientIdOptions = {}): string {
  const id = envClientId(opts.env ?? process.env) || cfg.clientId || (opts.builtin ?? DEFAULT_CLIENT_ID);
  if (!id) {
    throw new Error(
      "EVE Wingman is not set up yet: no EVE application (client ID) is configured. " +
        'Ask your AI client to "set up EVE Wingman" (the `setup` tool), or run `npx eve-wingman` in a terminal for a guided setup.',
    );
  }
  return id;
}

export function resolveCallbackPort(cfg: AppConfig): number {
  const env = process.env.EVE_CALLBACK_PORT ? Number(process.env.EVE_CALLBACK_PORT) : undefined;
  return env ?? cfg.callbackPort ?? DEFAULT_CALLBACK_PORT;
}

export function userAgent(): string {
  const extra = process.env.EVE_WINGMAN_USER_AGENT_CONTACT;
  return `${APP_NAME}/${APP_VERSION}${extra ? ` (${extra})` : ""} node/${process.versions.node}`;
}
