import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { configDir } from "./config.js";
import { piExpiring, piForecast } from "./pi.js";
import type { Context } from "./tools.js";

/**
 * PI alerts for `eve-wingman notify`, meant to run from Windows Task Scheduler.
 * Uses pi_expiring (extractors) and pi_forecast (storage that is about to get
 * full). Every extractor program is reported once (keyed by character, planet,
 * product and expiry time), every full storage once per colony snapshot and
 * character errors at most once a day. The dedupe state is a small non-secret JSON file in the config dir.
 */

export const DEFAULT_ALERT_HOURS = 2;
const DAY_MS = 86_400_000;
/** Extractor keys are kept this long after their expiry, then pruned. */
const KEEP_EXPIRED_MS = 7 * DAY_MS;
/** Storage keys outlive any extractor program, so an untouched colony is not reported again. */
const KEEP_STORAGE_MS = 30 * DAY_MS;

export interface NotifyState {
  version: 1;
  /** Dedupe key → ISO time after which the key may be pruned. */
  sent: Record<string, string>;
}

export interface ExtractorAlert {
  character: string;
  system: string;
  planet: string;
  product: string | null;
  expiry_time: string;
  expiry_time_local: string;
  hours_left: number;
  expired: boolean;
}

/** A launchpad / storage estimated to get (or to have become) full. */
export interface StorageAlert {
  character: string;
  planet: string;
  structure: string;
  full_at: string;
  full_at_local: string;
  hours_until_full: number;
}

export interface CheckResult {
  alerts: ExtractorAlert[];
  storage: StorageAlert[];
  errors: { character: string; error: string }[];
  state: NotifyState;
}

export const emptyState = (): NotifyState => ({ version: 1, sent: {} });

const extractorKey = (a: ExtractorAlert) => `x|${a.character}|${a.planet}|${a.product ?? ""}|${a.expiry_time}`;
/** One per colony snapshot: a new look at the colony in the game makes a new estimate. */
const storageKey = (a: { character: string; planet_id: number; pin_id: number; as_of: string }) =>
  `s|${a.character}|${a.planet_id}|${a.pin_id}|${a.as_of}`;
const errorKey = (e: { character: string; error: string }) => `e|${e.character}|${e.error}`;

/**
 * Finds extractors expiring (or expired) and storage getting full (or already full) within
 * `hours` that were not reported yet. A failing forecast does not hide extractor alerts.
 */
export async function checkExtractors(ctx: Context, hours: number, prev: NotifyState, now = Date.now()): Promise<CheckResult> {
  const sent: Record<string, string> = {};
  for (const [k, until] of Object.entries(prev.sent ?? {})) if (Date.parse(until) > now) sent[k] = until;

  const r = await piExpiring(ctx, hours);
  const alerts: ExtractorAlert[] = [];
  for (const e of r.extractors) {
    const k = extractorKey(e);
    if (k in sent) continue;
    sent[k] = new Date(Date.parse(e.expiry_time) + KEEP_EXPIRED_MS).toISOString();
    alerts.push(e);
  }
  const storage: StorageAlert[] = [];
  const found = [...(r.errors ?? [])];
  try {
    const forecast = await piForecast(ctx, undefined, hours, now);
    for (const c of forecast.colonies) {
      for (const s of c.structures) {
        if (!s.full_at || s.hours_until_full! > hours) continue;
        const k = storageKey({ character: c.character, planet_id: c.planet_id, pin_id: s.pin_id, as_of: c.as_of! });
        if (k in sent) continue;
        sent[k] = new Date(Math.max(Date.parse(s.full_at), now) + KEEP_STORAGE_MS).toISOString();
        storage.push({
          character: c.character,
          planet: c.planet,
          structure: s.structure,
          full_at: s.full_at,
          full_at_local: s.full_at_local!,
          hours_until_full: s.hours_until_full!,
        });
      }
    }
    // Characters that fail here usually failed above with the same message.
    for (const e of forecast.errors ?? []) if (!found.some((x) => x.character === e.character)) found.push(e);
  } catch (err) {
    found.push({ character: "PI forecast", error: (err as Error).message });
  }
  const errors = found.filter((e) => {
    const k = errorKey(e);
    if (k in sent) return false;
    sent[k] = new Date(now + DAY_MS).toISOString();
    return true;
  });
  return { alerts, storage, errors, state: { version: 1, sent } };
}

// ---- message ---------------------------------------------------------------------

const hm = (local: string) => local.slice(11, 16);

function remaining(hoursLeft: number): string {
  const mins = Math.max(0, Math.round(hoursLeft * 60));
  const h = Math.floor(mins / 60);
  return h ? `${h} sa ${mins % 60} dk` : `${mins} dk`;
}

export const MAX_BODY_LINES = 4;

/** Toast title and body lines (Turkish, local times). */
export function formatMessage(
  alerts: ExtractorAlert[],
  errors: { character: string; error: string }[],
  hours: number,
  storage: StorageAlert[] = [],
) {
  const expired = alerts.filter((a) => a.expired).length;
  const soon = alerts.length - expired;
  const isFull = (s: StorageAlert) => s.hours_until_full <= 0;
  const full = storage.filter(isFull).length;
  const filling = storage.length - full;
  const parts = [
    soon && `${soon} extractor ${hours} saat içinde bitiyor`,
    expired && `${expired} extractor bitti`,
    filling && `${filling} depo ${hours} saat içinde doluyor (tahmini)`,
    full && `${full} depo doldu (tahmini)`,
  ].filter(Boolean);
  const title = parts.length ? `EVE PI: ${parts.join(", ")}` : "EVE Wingman: PI kontrol edilemedi";
  const lines = [
    // Storage first: an overflow loses goods, and the toast only has room for a few lines.
    ...storage.map(
      (s) =>
        `${s.character} · ${s.planet} · ${s.structure} — ${isFull(s) ? `doldu ${hm(s.full_at_local)}` : `${hm(s.full_at_local)} dolar (${remaining(s.hours_until_full)})`}`,
    ),
    ...alerts.map(
      (a) =>
        `${a.character} · ${a.planet} · ${a.product ?? "?"} — ${a.expired ? `bitti ${hm(a.expiry_time_local)}` : `${hm(a.expiry_time_local)} (${remaining(a.hours_left)})`}`,
    ),
    ...errors.map((e) => `${e.character}: hata — ${e.error}`),
  ];
  const body =
    lines.length > MAX_BODY_LINES
      ? [...lines.slice(0, MAX_BODY_LINES - 1), `+${lines.length - MAX_BODY_LINES + 1} daha`]
      : lines;
  return { title, body };
}

// ---- Windows toast ---------------------------------------------------------------

export type Notifier = (title: string, body: string[]) => void;

/** AppUserModelID of Windows PowerShell; lets an unpackaged script raise toasts. */
const PS_APP_ID = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

// Text is passed in environment variables and XML-escaped inside PowerShell, never spliced into the script.
const TOAST_PS = `
$ErrorActionPreference = 'Stop'
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$esc = { param($s) [System.Security.SecurityElement]::Escape($s) }
$lines = ($env:EW_TOAST_BODY -split "\`n" | ForEach-Object { '<text>' + (& $esc $_) + '</text>' }) -join ''
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast duration="long"><visual><binding template="ToastGeneric"><text>' + (& $esc $env:EW_TOAST_TITLE) + '</text>' + $lines + '</binding></visual><audio src="ms-winsoundevent:Notification.Reminder"/></toast>')
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${PS_APP_ID}').Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`;

export const windowsToast: Notifier = (title, body) => {
  if (process.platform !== "win32") throw new Error("Windows toast notifications are only available on Windows.");
  // A ToastGeneric binding shows the title plus at most two text elements; fold the rest into the last one.
  const texts = body.length > 2 ? [body[0], body.slice(1).join("\n")] : body;
  const res = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(TOAST_PS, "utf16le").toString("base64")],
    { env: { ...process.env, EW_TOAST_TITLE: title, EW_TOAST_BODY: texts.join("\n") }, encoding: "utf8", windowsHide: true, timeout: 30_000 },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`Toast failed (exit ${res.status}): ${res.stderr.trim()}`);
};

// ---- state file and log ----------------------------------------------------------

export const statePath = () => path.join(configDir(), "notify-state.json");
export const logPath = () => path.join(configDir(), "notify.log");

export async function loadState(file = statePath()): Promise<NotifyState> {
  try {
    const s = JSON.parse(await fs.readFile(file, "utf8")) as Partial<NotifyState>;
    return { version: 1, sent: s.sent ?? {} };
  } catch (err: any) {
    if (err?.code === "ENOENT") return emptyState();
    if (err instanceof SyntaxError) return emptyState(); // corrupt file: start over rather than fail every run
    throw err;
  }
}

export async function saveState(state: NotifyState, file = statePath()): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  await fs.rename(tmp, file);
}

const LOG_MAX_BYTES = 256 * 1024;

export async function appendLog(line: string, file = logPath()): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    if ((await fs.stat(file)).size > LOG_MAX_BYTES) await fs.rename(file, file + ".old");
  } catch {
    /* no log yet */
  }
  await fs.appendFile(file, `${new Date().toISOString()} ${line}\n`, "utf8");
}

// ---- one run ---------------------------------------------------------------------

export interface RunOptions {
  hours?: number;
  /** Print instead of notifying and leave the state file untouched. */
  dryRun?: boolean;
  notifier?: Notifier;
  stateFile?: string;
  now?: number;
}

/**
 * One check: load state, find new alerts, raise one toast for all of them,
 * then save state. State is only saved after the toast succeeded, so a failed
 * toast is retried on the next run.
 */
export async function runNotify(ctx: Context, opts: RunOptions = {}) {
  const hours = opts.hours ?? DEFAULT_ALERT_HOURS;
  const prev = await loadState(opts.stateFile);
  const { alerts, storage, errors, state } = await checkExtractors(ctx, hours, prev, opts.now);
  const notified = alerts.length + storage.length + errors.length > 0;
  const msg = notified ? formatMessage(alerts, errors, hours, storage) : null;
  if (!opts.dryRun) {
    if (msg) (opts.notifier ?? windowsToast)(msg.title, msg.body);
    await saveState(state, opts.stateFile);
  }
  return { hours, alerts, storage, errors, message: msg, dry_run: !!opts.dryRun };
}
