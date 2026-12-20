import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Reads the chat logs the EVE client writes to Documents\EVE\logs\Chatlogs
 * (when "Log chat to file" is on, the default). Read-only: nothing here touches
 * the game client or changes the log files.
 *
 *   File name   <Channel>_<YYYYMMDD>_<HHMMSS>_<listener character id>.txt, UTC
 *   Encoding    UTF-16LE, a BOM at the start of the file and of every message line
 *   Header      "Channel Name:", "Listener:", "Session started:" lines
 *   Message     [ 2026.12.18 06:10:58 ] Sender > text          (times are UTC)
 *
 * The Local channel logs "EVE System > Channel changed to Local : <system>" on every
 * system change, which gives a character's current system without any ESI scope.
 */

export interface ChatLine {
  /** ISO 8601 UTC. */
  time: string;
  sender: string;
  text: string;
}

export interface ChatLog {
  channel: string | null;
  listener: string | null;
  lines: ChatLine[];
}

export interface LogFile {
  file: string;
  channel: string;
  /** Session start from the file name, epoch ms (UTC). */
  started: number;
  /** Listener character id; older clients left it out of the name. */
  listenerId: string | null;
  mtimeMs: number;
}

export interface Position {
  character: string;
  system: string;
  /** When the character entered the system (UTC ISO). */
  since: string;
  /** Last write to any of the character's chat logs: the client was running then. */
  last_seen: string;
}

export const SYSTEM_SENDER = "EVE System";
/** Only files whose session started this recently are looked at (a session rarely lasts longer). */
export const SESSION_DAYS = 3;

const NAME_RE = /^(.+)_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)(?:_(\d+))?\.txt$/i;
const LINE_RE = /^\[ (\d{4})\.(\d\d)\.(\d\d) (\d\d):(\d\d):(\d\d) \] (.*?) > (.*)$/;

export function parseLogName(name: string): Omit<LogFile, "file" | "mtimeMs"> | null {
  const m = NAME_RE.exec(name);
  if (!m) return null;
  return { channel: m[1], started: Date.UTC(+m[2], +m[3] - 1, +m[4], +m[5], +m[6], +m[7]), listenerId: m[8] ?? null };
}

export const decodeLog = (buf: Uint8Array) => Buffer.from(buf).toString("utf16le");

export function parseLog(text: string): ChatLog {
  const log: ChatLog = { channel: null, listener: null, lines: [] };
  let inBody = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\uFEFF/g, "");
    const m = LINE_RE.exec(line);
    if (m) {
      inBody = true;
      log.lines.push({ time: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`, sender: m[7].trim(), text: m[8] });
    } else if (!inBody) {
      const h = /^\s*(Channel Name|Listener):\s*(.*?)\s*$/.exec(line);
      if (h?.[1] === "Channel Name") log.channel = h[2];
      else if (h?.[1] === "Listener") log.listener = h[2];
    } else if (line.trim() && log.lines.length) {
      // A message with a line break in it continues on the next line.
      log.lines[log.lines.length - 1].text += "\n" + line;
    }
  }
  return log;
}

/** The last "Channel changed to Local : <system>" in a Local log. */
export function lastSystem(lines: ChatLine[]): { system: string; time: string } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].sender !== SYSTEM_SENDER) continue;
    const m = / : (.+?)\s*$/.exec(lines[i].text);
    if (m) return { system: m[1], time: lines[i].time };
  }
  return null;
}

/** Where the chat logs may be: explicit setting, EVE_CHATLOG_DIR, then Documents (plain and OneDrive). */
export function chatlogCandidates(override?: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const tail = ["EVE", "logs", "Chatlogs"];
  const roots = [home, env.OneDrive, env.OneDriveConsumer].filter((x): x is string => !!x);
  return [...new Set([override, env.EVE_CHATLOG_DIR, ...roots.map((r) => path.join(r, "Documents", ...tail))].filter((x): x is string => !!x))];
}

export async function findChatlogDir(override?: string): Promise<string> {
  const candidates = chatlogCandidates(override);
  for (const dir of candidates) {
    if (await fs.stat(dir).then((s) => s.isDirectory(), () => false)) return dir;
  }
  throw new Error(
    `EVE chat log folder not found (looked in: ${candidates.join("; ")}). Turn on "Log chat to file" in the game's chat settings, or set the folder with \`eve-wingman radar set --chatlogs <dir>\`.`,
  );
}

/** Log files whose session started in the last SESSION_DAYS, with their modification time. */
export async function recentLogs(dir: string, now = Date.now()): Promise<LogFile[]> {
  const out: LogFile[] = [];
  for (const name of await fs.readdir(dir)) {
    const p = parseLogName(name);
    if (!p || p.started < now - SESSION_DAYS * 86_400_000) continue;
    const file = path.join(dir, name);
    const st = await fs.stat(file).catch(() => null);
    if (st) out.push({ ...p, file, mtimeMs: st.mtimeMs });
  }
  return out;
}

export const readLog = async (file: string) => parseLog(decodeLog(await fs.readFile(file)));

const isLocal = (f: LogFile) => f.channel.toLowerCase() === "local";

/**
 * Current system of every character whose client wrote a chat log in the last
 * `idleHours`: the last system change in its newest Local log. A character that
 * logged off less than `idleHours` ago is still listed, at the system it left from.
 */
export async function characterPositions(files: LogFile[], idleHours: number, now = Date.now()): Promise<Position[]> {
  const byListener = new Map<string, LogFile[]>();
  for (const f of files) {
    if (!f.listenerId) continue;
    byListener.set(f.listenerId, [...(byListener.get(f.listenerId) ?? []), f]);
  }
  const out: Position[] = [];
  for (const group of byListener.values()) {
    const lastSeen = Math.max(...group.map((f) => f.mtimeMs));
    if (lastSeen < now - idleHours * 3_600_000) continue;
    const local = group.filter(isLocal).sort((a, b) => b.started - a.started)[0];
    if (!local) continue;
    const log = await readLog(local.file).catch(() => null);
    const at = log && lastSystem(log.lines);
    if (!log?.listener || !at) continue;
    out.push({ character: log.listener, system: at.system, since: at.time, last_seen: new Date(lastSeen).toISOString().replace(/\.\d+Z$/, "Z") });
  }
  return out.sort((a, b) => a.character.localeCompare(b.character));
}
