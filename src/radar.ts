import { promises as fs } from "node:fs";
import path from "node:path";
import { type ChatLog, type LogFile, type Position, SYSTEM_SENDER, characterPositions, findChatlogDir, readLog, recentLogs } from "./chatlog.js";
import { type AppConfig, configDir, loadConfig } from "./config.js";
import { type EntityKind, type Killmail, type Party, ZKB_KEY, groupOf, isInternal, loadKillmails, lookupName, nameAll, systemInfos, topCounts } from "./intel.js";
import { type Notifier, windowsToast } from "./notify.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, round } from "./tools.js";

/**
 * Kill radar for `eve-wingman radar` and the radar_check tool.
 *
 * Where the user's characters are comes from the game's own Local chat logs (no ESI
 * scope, no contact with the client). zKillboard is then asked for
 *   - the latest kills by every watched character / corporation / alliance, and
 *   - the latest kills in every system a character is in (unless localKills is off),
 * and a kill is reported when a watched group made it within `jumps` stargate jumps of
 * a character, or anyone made it in a character's own system. A kill by a pilot watched
 * by name (not only through a corporation or alliance) is a priority kill: it leads the
 * notification. Chat lines that mention
 * a keyword or a watched name (or are written by a watched pilot) are reported too.
 *
 * zKillboard gets a killmail some minutes after the kill, so this shows where
 * hostiles have just been active, not who is in local right now.
 */

export const DEFAULT_JUMPS = 5;
export const DEFAULT_MINUTES = 60;
export const DEFAULT_IDLE_HOURS = 12;
export const MAX_WATCH = 10;
/** Bare killmails fetched from ESI per zKillboard list. */
const RADAR_HYDRATE = 20;
const MAX_CHAT_TEXT = 200;
const POD_TYPES = new Set([670, 33328]);

export interface RadarSettings {
  watch: string[];
  keywords: string[];
  jumps: number;
  localKills: boolean;
  chatlogs?: string;
}

/**
 * The watch list after adding and removing names (case-insensitive; a name already on it is kept as it is).
 * Throws when a name to remove is not on the list or the result is longer than MAX_WATCH.
 */
export function editWatch(current: string[], add: string[], remove: string[]): string[] {
  const key = (s: string) => s.trim().toLowerCase();
  const gone = new Set(remove.map(key));
  const missing = remove.filter((r) => !current.some((c) => key(c) === key(r)));
  if (missing.length) throw new Error(`Not on the watch list: ${missing.join(", ")}`);
  const next = current.filter((c) => !gone.has(key(c)));
  for (const a of add) if (a.trim() && !next.some((c) => key(c) === key(a))) next.push(a.trim());
  if (next.length > MAX_WATCH) throw new Error(`At most ${MAX_WATCH} watched names (this would make ${next.length})`);
  return next;
}

export const radarSettings = (cfg: Pick<AppConfig, "radar">): RadarSettings => ({
  watch: cfg.radar?.watch ?? [],
  keywords: cfg.radar?.keywords ?? [],
  jumps: cfg.radar?.jumps ?? DEFAULT_JUMPS,
  localKills: cfg.radar?.localKills ?? true,
  chatlogs: cfg.radar?.chatlogs,
});

export interface RadarKill {
  killmail_id: number;
  time: string;
  time_local: string | null;
  minutes_ago: number;
  system: string;
  security: number;
  /** Watched names among the attackers, pilots first; empty for a kill reported only because it is in a character's system. */
  watched: string[];
  /** A pilot watched by name is among the attackers. */
  priority: boolean;
  /** The closest character. jumps 0 = same system. */
  nearest: { character: string; from: string; jumps: number };
  victim_ship: string | null;
  victim_group: string | null;
  pod: boolean;
  /** Largest player group among the attackers. */
  attacker_group: string | null;
  attackers: number;
  value: number;
  url: string;
}

export interface ChatAlert {
  time: string;
  time_local: string | null;
  channel: string;
  sender: string;
  text: string;
  matched: string;
}

export interface ScanOptions {
  settings: RadarSettings;
  /** How far back to look for kills. */
  minutes?: number;
  /** Chat lines at or after this time (epoch ms) are checked; omitted = no chat check. */
  chatSince?: number;
  idleHours?: number;
  now?: number;
  /** Chat log files (tests); default: read the chat log folder. */
  files?: LogFile[];
}

interface Watched {
  name: string;
  kind: EntityKind;
  id: number;
  has: (p: Party) => boolean;
}

export async function resolveWatched(ctx: Context, name: string): Promise<Watched> {
  const hits = await lookupName(ctx, name);
  const kind = (["alliance", "corporation", "character"] as const).find((k) => hits[k]);
  if (!kind) throw new Error(`no alliance, corporation or character named "${name}" (the name must be exact)`);
  const { id, name: exact } = hits[kind]!;
  const has = (p: Party) => (kind === "alliance" ? p.alliance_id : kind === "corporation" ? p.corporation_id : p.character_id) === id;
  return { name: exact, kind, id, has };
}

export async function radarScan(ctx: Context, opts: ScanOptions) {
  const { settings } = opts;
  const now = opts.now ?? Date.now();
  const minutes = opts.minutes ?? DEFAULT_MINUTES;
  const errors: string[] = [];
  const files = opts.files ?? (await recentLogs(await findChatlogDir(settings.chatlogs), now));

  const found = await characterPositions(files, opts.idleHours ?? DEFAULT_IDLE_HOURS, now);
  const positions = await Promise.all(
    found.map(async (p) => ({ ...p, system_id: (await lookupName(ctx, p.system).catch(() => null))?.system?.id ?? null })),
  );
  const watched = (
    await Promise.all(
      settings.watch.slice(0, MAX_WATCH).map((name) =>
        resolveWatched(ctx, name).catch((err: Error) => {
          errors.push(`watch "${name}": ${err.message}`);
          return null;
        }),
      ),
    )
  ).filter((w): w is Watched => w !== null);

  // zKillboard wants pastSeconds in whole hours.
  const past = Math.ceil(minutes / 60) * 3600;
  const hereIds = [...new Set(positions.map((p) => p.system_id).filter((id): id is number => id !== null))];
  const sources = [
    ...watched.map((w) => ({ what: w.name, path: `/kills/${ZKB_KEY[w.kind]}/${w.id}` })),
    ...(settings.localKills ? hereIds.map((id) => ({ what: `system ${id}`, path: `/kills/solarSystemID/${id}` })) : []),
  ];
  // zKillboard sometimes keeps answering 503 for one exact URL; the next wider window is a different URL
  // and the kills are filtered by time below anyway.
  const load = (base: string) =>
    loadKillmails(ctx, `${base}/pastSeconds/${past}/`, RADAR_HYDRATE).catch(() => loadKillmails(ctx, `${base}/pastSeconds/${past + 3600}/`, RADAR_HYDRATE));
  const byId = new Map<number, Killmail>();
  await Promise.all(
    sources.map(async (s) => {
      try {
        for (const km of (await load(s.path)).killmails) byId.set(km.killmail_id, km);
      } catch (err) {
        errors.push(`zKillboard ${s.what}: ${(err as Error).message}`);
      }
    }),
  );
  const fresh = [...byId.values()].filter((km) => now - Date.parse(km.killmail_time) <= minutes * 60_000);

  const routeCache = new Map<string, Promise<number | null>>();
  /** Stargate jumps between two systems; null when there is no route (wormhole space). */
  const jumpsBetween = (from: number, to: number) => {
    if (from === to) return Promise.resolve(0);
    const key = `${from}>${to}`;
    if (!routeCache.has(key)) {
      routeCache.set(key, ctx.esi.request<number[]>(`/route/${from}/${to}`, { query: { flag: "shortest" } }).then((r) => r.data.length - 1, () => null));
    }
    return routeCache.get(key)!;
  };

  const picked: { km: Killmail; watched: string[]; priority: boolean; nearest: RadarKill["nearest"] }[] = [];
  for (const km of fresh) {
    const hits = watched.filter((w) => km.attackers.some(w.has));
    const pilots = hits.filter((w) => w.kind === "character");
    const by = [...pilots, ...hits.filter((w) => w.kind !== "character")].map((w) => w.name);
    const local = settings.localKills && !km.zkb.npc && !isInternal(km);
    if (!by.length && !local) continue;
    let nearest: RadarKill["nearest"] | null = null;
    for (const p of positions) {
      if (p.system_id === null) continue;
      // Without a watched attacker only the character's own system counts: no route needed.
      const jumps = by.length ? await jumpsBetween(p.system_id, km.solar_system_id) : p.system_id === km.solar_system_id ? 0 : null;
      if (jumps !== null && (!nearest || jumps < nearest.jumps)) nearest = { character: p.character, from: p.system, jumps };
    }
    if (!nearest || nearest.jumps > (by.length ? settings.jumps : 0)) continue;
    picked.push({ km, watched: by, priority: pilots.length > 0, nearest });
  }
  picked.sort((a, b) => b.km.killmail_time.localeCompare(a.km.killmail_time));

  const sys = await systemInfos(ctx, picked.map((x) => x.km.solar_system_id));
  const topGroup = (km: Killmail) => topCounts(km.attackers.filter((a) => a.character_id).map(groupOf), 1)[0]?.[0];
  const nm = await nameAll(ctx, picked.flatMap(({ km }) => [km.victim.ship_type_id, groupOf(km.victim), topGroup(km)]));
  const kills: RadarKill[] = picked.map(({ km, watched: by, priority, nearest }) => ({
    killmail_id: km.killmail_id,
    time: km.killmail_time,
    time_local: toLocal(km.killmail_time),
    minutes_ago: Math.max(0, Math.round((now - Date.parse(km.killmail_time)) / 60_000)),
    system: sys.get(km.solar_system_id)!.name,
    security: sys.get(km.solar_system_id)!.security,
    watched: by,
    priority,
    nearest,
    victim_ship: nm.get(km.victim.ship_type_id!) ?? null,
    victim_group: nm.get(groupOf(km.victim)!) ?? null,
    pod: POD_TYPES.has(km.victim.ship_type_id!),
    attacker_group: nm.get(topGroup(km)!) ?? null,
    attackers: km.attackers.length,
    value: round(km.zkb.totalValue ?? 0, 0),
    url: `https://zkillboard.com/kill/${km.killmail_id}/`,
  }));

  const chat = opts.chatSince === undefined ? [] : await chatAlerts(files, [...settings.keywords, ...watched.map((w) => w.name)], opts.chatSince);

  return {
    timezone: localTimeZone(),
    positions: positions.map(({ system_id, ...p }) => ({ ...p, since_local: toLocal(p.since), last_seen_local: toLocal(p.last_seen), known_system: system_id !== null })),
    watching: watched.map((w) => ({ name: w.name, kind: w.kind })),
    jumps: settings.jumps,
    minutes,
    local_kills: settings.localKills,
    kills,
    chat,
    errors,
    note: `Positions are the last system change in each character's Local chat log; a character whose client wrote no chat log for ${opts.idleHours ?? DEFAULT_IDLE_HOURS} h is left out, one that logged off more recently is still listed. kills: by a watched name within ${settings.jumps} stargate jumps of a character${settings.localKills ? ", or by anyone (NPC-only and internal kills left out) in a character's own system" : ""}, in the last ${minutes} min. priority marks a kill by a pilot who is on the watch list by name. zKillboard receives a kill some minutes after it happens, and shows where hostiles were active, not who is in local now. Wormhole systems have no stargate route, so there only same-system kills are reported.`,
  };
}

/** New chat lines by someone other than the user's characters that contain a term (or are written by a watched name), one per message across listeners. */
export async function chatAlerts(files: LogFile[], terms: string[], since: number): Promise<ChatAlert[]> {
  const wanted = terms.map((t) => t.trim()).filter(Boolean);
  if (!wanted.length) return [];
  const seen = new Set<string>();
  const out: ChatAlert[] = [];
  const logs = (
    await Promise.all(files.filter((f) => f.mtimeMs >= since).map(async (f) => ({ f, log: await readLog(f.file).catch(() => null) })))
  ).filter((x): x is { f: LogFile; log: ChatLog } => x.log !== null);
  // A line one of the user's characters wrote also shows up in the other characters' logs.
  const own = new Set(logs.map((x) => x.log.listener));
  for (const { f, log } of logs) {
    for (const line of log.lines) {
      if (Date.parse(line.time) < since || line.sender === SYSTEM_SENDER || own.has(line.sender)) continue;
      const hay = `${line.sender}\n${line.text}`.toLowerCase();
      const matched = wanted.find((t) => hay.includes(t.toLowerCase()));
      const key = `${f.channel}|${line.time}|${line.sender}|${line.text}`;
      if (!matched || seen.has(key)) continue;
      seen.add(key);
      out.push({
        time: line.time,
        time_local: toLocal(line.time),
        channel: log.channel ?? f.channel,
        sender: line.sender,
        text: line.text.length > MAX_CHAT_TEXT ? line.text.slice(0, MAX_CHAT_TEXT) + "…" : line.text,
        matched,
      });
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time));
}

// ---- message ---------------------------------------------------------------------

const hm = (local: string | null) => (local ? local.slice(11, 16) : "?");
const where = (k: RadarKill) => (k.nearest.jumps === 0 ? "aynı sistem" : `${k.nearest.jumps} jump`);
export const MAX_RADAR_LINES = 4;

export const PRIORITY_MARK = "⚠";

/** Toast title and body lines (Turkish, local times): kills by a pilot watched by name first, then the nearest kill. */
export function formatRadar(kills: RadarKill[], chat: ChatAlert[]) {
  const sorted = [...kills].sort((a, b) => Number(b.priority) - Number(a.priority) || a.nearest.jumps - b.nearest.jumps || b.time.localeCompare(a.time));
  const top = sorted[0];
  const title = top
    ? `EVE radar${top.priority ? ` ${PRIORITY_MARK} PİLOT` : ""}: ${top.watched[0] ?? top.attacker_group ?? "kill"} · ${top.system} (${where(top)})${sorted.length > 1 ? ` +${sorted.length - 1}` : ""}`
    : `EVE radar: sohbette "${chat[0].matched}"`;
  const lines = [
    ...sorted.map(
      (k) =>
        `${k.priority ? `${PRIORITY_MARK} ` : ""}${k.system} ${(k.security + 0).toFixed(1)} · ${where(k)} (${k.nearest.character}) · ${k.watched.join(", ") || k.attacker_group || "?"} → ${k.victim_ship ?? "?"} · ${hm(k.time_local)}`,
    ),
    ...chat.map((c) => `${c.channel} · ${c.sender}: ${c.text.replace(/\s+/g, " ").slice(0, 80)}`),
  ];
  const body = lines.length > MAX_RADAR_LINES ? [...lines.slice(0, MAX_RADAR_LINES - 1), `+${lines.length - MAX_RADAR_LINES + 1} daha`] : lines;
  return { title, body };
}

// ---- state and one run -----------------------------------------------------------

export interface RadarState {
  version: 1;
  /** Dedupe key → ISO time after which the key may be pruned. */
  seen: Record<string, string>;
  /** End of the last run: chat lines from then on are new. */
  last_run?: string;
}

export const radarStatePath = () => path.join(configDir(), "radar-state.json");
export const radarLogPath = () => path.join(configDir(), "radar.log");
/** Kills and chat lines stay in the dedupe state this long. */
const KEEP_SEEN_MS = 6 * 3_600_000;
/** After a pause (PC asleep, task not running) chat older than this is not reported. */
const MAX_CHAT_LOOKBACK_MS = 30 * 60_000;

export async function loadRadarState(file = radarStatePath()): Promise<RadarState> {
  try {
    const s = JSON.parse(await fs.readFile(file, "utf8")) as Partial<RadarState>;
    return { version: 1, seen: s.seen ?? {}, last_run: s.last_run };
  } catch (err: any) {
    if (err?.code === "ENOENT" || err instanceof SyntaxError) return { version: 1, seen: {} };
    throw err;
  }
}

async function saveRadarState(state: RadarState, file = radarStatePath()) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  await fs.rename(tmp, file);
}

export interface RadarRunOptions {
  settings?: RadarSettings;
  /** Print instead of notifying and leave the state file untouched. */
  dryRun?: boolean;
  notifier?: Notifier;
  stateFile?: string;
  now?: number;
  files?: LogFile[];
  minutes?: number;
}

/**
 * One check: every kill and chat line is notified once. The first run reports
 * no chat history. State is saved only after the toast succeeded.
 */
export async function runRadar(ctx: Context, opts: RadarRunOptions = {}) {
  const now = opts.now ?? Date.now();
  const settings = opts.settings ?? radarSettings(await loadConfig());
  const prev = await loadRadarState(opts.stateFile);
  const lastRun = prev.last_run ? Date.parse(prev.last_run) : now;
  const scan = await radarScan(ctx, {
    settings,
    minutes: opts.minutes,
    chatSince: Math.max(lastRun, now - MAX_CHAT_LOOKBACK_MS),
    now,
    files: opts.files,
  });

  const seen: Record<string, string> = {};
  for (const [k, until] of Object.entries(prev.seen)) if (Date.parse(until) > now) seen[k] = until;
  const until = new Date(now + KEEP_SEEN_MS).toISOString();
  const isNew = (key: string) => {
    if (key in seen) return false;
    seen[key] = until;
    return true;
  };
  const kills = scan.kills.filter((k) => isNew(`k|${k.killmail_id}`));
  const chat = scan.chat.filter((c) => isNew(`c|${c.channel}|${c.time}|${c.sender}|${c.text}`));
  const message = kills.length + chat.length > 0 ? formatRadar(kills, chat) : null;
  if (!opts.dryRun) {
    if (message) (opts.notifier ?? windowsToast)(message.title, message.body);
    await saveRadarState({ version: 1, seen, last_run: new Date(now).toISOString() }, opts.stateFile);
  }
  return { positions: scan.positions as (Position & { known_system: boolean })[], watching: scan.watching, kills, chat, errors: scan.errors, message, dry_run: !!opts.dryRun };
}
