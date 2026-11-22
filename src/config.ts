import { promises as fs } from "node:fs";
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
  characters: CharacterRecord[];
}

export const APP_NAME = "eve-wingman";
export const APP_VERSION = "0.1.0";
export const DEFAULT_CALLBACK_PORT = 8642;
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
] as const;

export type Scope = (typeof SCOPES)[number];

export function configDir(): string {
  if (process.env.EVE_WINGMAN_CONFIG_DIR) return process.env.EVE_WINGMAN_CONFIG_DIR;
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), APP_NAME);
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", APP_NAME);
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), APP_NAME);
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

export function resolveClientId(cfg: AppConfig): string {
  const id = process.env.EVE_CLIENT_ID ?? cfg.clientId;
  if (!id) {
    throw new Error(
      "No EVE SSO client ID configured. Register an application at https://developers.eveonline.com/applications " +
        "and run `eve-wingman setup --client-id <id>` (or set EVE_CLIENT_ID).",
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
