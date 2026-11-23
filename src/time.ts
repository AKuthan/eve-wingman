/**
 * Local-time companions for the UTC timestamps ESI returns. Tools keep every UTC
 * field and add `<field>_local` next to it, rendered in the zone from
 * EVE_WINGMAN_TIMEZONE (IANA name, default Europe/Istanbul).
 */

export const DEFAULT_TIMEZONE = "Europe/Istanbul";

const formatters = new Map<string, Intl.DateTimeFormat>();
let warned: string | undefined;

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, f);
  }
  return f;
}

/** Effective IANA zone. An invalid EVE_WINGMAN_TIMEZONE falls back to the default (warned once on stderr). */
export function localTimeZone(): string {
  const env = process.env.EVE_WINGMAN_TIMEZONE?.trim();
  if (!env) return DEFAULT_TIMEZONE;
  try {
    formatter(env);
    return env;
  } catch {
    if (warned !== env) {
      warned = env;
      console.error(`EVE_WINGMAN_TIMEZONE="${env}" is not a valid IANA time zone; using ${DEFAULT_TIMEZONE}.`);
    }
    return DEFAULT_TIMEZONE;
  }
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");

/**
 * ISO 8601 wall-clock time with UTC offset in the local zone, e.g.
 * "2026-11-23T21:30:00+03:00". Returns null for null / undefined / unparseable input.
 */
export function toLocal(iso: string | null | undefined, zone = localTimeZone()): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const t = Math.floor(ms / 1000) * 1000;
  const p = Object.fromEntries(formatter(zone).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offMin = Math.round((wall - t) / 60_000);
  const sign = offMin < 0 ? "-" : "+";
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${pad(Math.trunc(offMin / 60))}:${pad(offMin % 60)}`;
}
