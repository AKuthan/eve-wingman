import { toLocal, localTimeZone } from "./time.js";
import { type Context, round } from "./tools.js";

/**
 * Public PvP intel from zKillboard and ESI (no login):
 *
 *   pilot_intel    who a character / corporation / alliance is: zKillboard totals, where
 *                  and what they kill, who they fly with, who kills them
 *   system_threat  how dangerous a solar system is: gates, last-hour ESI activity, who
 *                  kills there, recent kills, jump counts to chosen systems
 *   route_threat   the stargate route between two systems and the recent kills in
 *                  every system on it
 *
 *   zKillboard  /stats/{type}ID/{id}/   /kills/{type}ID/{id}/   /losses/{type}ID/{id}/
 *               /kills/solarSystemID/{id}/   /kills/solarSystemID/{id}/pastSeconds/{s}/
 *   ESI         POST /universe/ids, /characters/{id}, /corporations/{id}, /alliances/{id},
 *               /universe/systems/{id}, /universe/constellations/{id}, /universe/stargates/{id},
 *               /universe/system_kills, /universe/system_jumps, /route/{from}/{to},
 *               /killmails/{id}/{hash} (only when zKillboard gives a bare id + hash)
 */

/** zKillboard returns at most this many killmails per list page. */
export const ZKB_PAGE = 200;
/** Bare killmails (id + hash only) fetched from ESI per list, newest first. */
export const MAX_HYDRATE = 100;
export const RECENT_ROWS = 10;
export const TOP_ROWS = 8;
export const MAX_ROUTES = 10;

export interface Party {
  character_id?: number;
  corporation_id?: number;
  alliance_id?: number;
  faction_id?: number;
  ship_type_id?: number;
  final_blow?: boolean;
}

export interface Killmail {
  killmail_id: number;
  killmail_time: string;
  solar_system_id: number;
  victim: Party;
  attackers: Party[];
  zkb: { hash: string; totalValue?: number; npc?: boolean; solo?: boolean };
}

type ZkbRow = Partial<Killmail> & { killmail_id: number; zkb: Killmail["zkb"] };

export type EntityKind = "character" | "corporation" | "alliance";
export const ZKB_KEY: Record<EntityKind, string> = { character: "characterID", corporation: "corporationID", alliance: "allianceID" };

/** Security status as the game shows it: one decimal, and anything in (0, 0.05) shows as 0.1. */
export function displaySecurity(sec: number): number {
  return sec > 0 && sec < 0.05 ? 0.1 : round(sec, 1);
}

export function securityBand(sec: number): "high" | "low" | "null" {
  const s = displaySecurity(sec);
  return s >= 0.5 ? "high" : s > 0 ? "low" : "null";
}

/** The group a party flies for: alliance, else corporation, else NPC faction. */
export const groupOf = (p: Party) => p.alliance_id ?? p.corporation_id ?? p.faction_id;

/** [key, count] pairs, most frequent first, ties broken by key order of first appearance. */
export function topCounts<K>(keys: Iterable<K | undefined>, n = TOP_ROWS): [K, number][] {
  const m = new Map<K, number>();
  for (const k of keys) if (k !== undefined) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// ---- shared lookups ---------------------------------------------------------------

interface SystemInfo {
  id: number;
  name: string;
  security: number;
  band: "high" | "low" | "null";
  constellation_id: number;
  region_id: number;
  stargates: number[];
}

async function systemInfo(ctx: Context, id: number): Promise<SystemInfo> {
  const { data: s } = await ctx.esi.request<{
    name: string;
    security_status: number;
    constellation_id: number;
    stargates?: number[];
  }>(`/universe/systems/${id}`);
  const { data: c } = await ctx.esi.request<{ region_id: number }>(`/universe/constellations/${s.constellation_id}`);
  return {
    id,
    name: s.name,
    security: displaySecurity(s.security_status),
    band: securityBand(s.security_status),
    constellation_id: s.constellation_id,
    region_id: c.region_id,
    stargates: s.stargates ?? [],
  };
}

export async function systemInfos(ctx: Context, ids: number[]): Promise<Map<number, SystemInfo>> {
  const unique = [...new Set(ids)];
  // Abyssal / unknown systems 404 on ESI; keep them as "#id" in null-sec instead of failing.
  const infos = await Promise.all(
    unique.map((id) =>
      systemInfo(ctx, id).catch(
        (): SystemInfo => ({ id, name: `#${id}`, security: -1, band: "null", constellation_id: 0, region_id: 0, stargates: [] }),
      ),
    ),
  );
  return new Map(infos.map((s) => [s.id, s]));
}

/** POST /universe/ids for one name; exact (case-insensitive) hits per category. */
export async function lookupName(ctx: Context, name: string) {
  const { data } = await ctx.esi.request<Partial<Record<string, { id: number; name: string }[]>>>("/universe/ids", {
    method: "POST",
    body: [name.trim()],
  });
  const exact = (cat: string) => data[cat]?.find((x) => x.name.toLowerCase() === name.trim().toLowerCase()) ?? null;
  return { character: exact("characters"), corporation: exact("corporations"), alliance: exact("alliances"), system: exact("systems") };
}

/**
 * zKillboard list → full killmails, newest first. Rows that already carry the ESI
 * fields are used as they are; bare rows (id + hash) are fetched from ESI, at most
 * `maxHydrate` of them (the rest are counted in `skipped`).
 */
export async function loadKillmails(ctx: Context, path: string, maxHydrate = MAX_HYDRATE) {
  const rows = await ctx.zkb.get<ZkbRow[]>(path);
  if (!Array.isArray(rows)) return { killmails: [] as Killmail[], skipped: 0 };
  let budget = maxHydrate;
  let skipped = 0;
  const out = await Promise.all(
    rows.map(async (r): Promise<Killmail | null> => {
      if (r.killmail_time && r.victim && r.attackers && r.solar_system_id) return r as Killmail;
      if (!r.zkb?.hash || budget <= 0) {
        skipped++;
        return null;
      }
      budget--;
      try {
        const { data } = await ctx.esi.request<Omit<Killmail, "zkb">>(`/killmails/${r.killmail_id}/${r.zkb.hash}`);
        return { ...data, zkb: r.zkb };
      } catch {
        skipped++;
        return null;
      }
    }),
  );
  const killmails = out.filter((k): k is Killmail => k !== null).sort((a, b) => b.killmail_time.localeCompare(a.killmail_time));
  return { killmails, skipped };
}

/** Names for every id the summaries mention (ships, groups, regions). Unknown ids become "#id". */
export async function nameAll(ctx: Context, ids: Iterable<number | undefined>) {
  const wanted = [...new Set([...ids].filter((x): x is number => typeof x === "number" && x > 0))];
  try {
    return await ctx.names.names(wanted);
  } catch {
    // POST /universe/names fails the whole batch on one bad id; fall back per id.
    const out = new Map<number, string>();
    for (const id of wanted) out.set(id, (await ctx.names.names([id]).catch(() => null))?.get(id) ?? `#${id}`);
    return out;
  }
}

function areaSummary(kms: Killmail[], sys: Map<number, SystemInfo>, nm: Map<number, string>) {
  const bands = { high: 0, low: 0, null: 0 };
  for (const k of kms) bands[sys.get(k.solar_system_id)!.band]++;
  return {
    security_bands: bands,
    top_regions: topCounts(kms.map((k) => sys.get(k.solar_system_id)!.region_id)).map(([id, count]) => ({ region: nm.get(id) ?? "Unknown", count })),
    top_systems: topCounts(kms.map((k) => k.solar_system_id)).map(([id, count]) => {
      const s = sys.get(id)!;
      return { system: s.name, security: s.security, region: nm.get(s.region_id) ?? "Unknown", count };
    }),
  };
}

const timeSpan = (kms: Killmail[]) => {
  const newest = kms[0]?.killmail_time ?? null;
  const oldest = kms[kms.length - 1]?.killmail_time ?? null;
  return { newest, newest_local: toLocal(newest), oldest, oldest_local: toLocal(oldest) };
};

// ---- pilot_intel ------------------------------------------------------------------

interface ZkbStats {
  shipsDestroyed?: number;
  shipsLost?: number;
  iskDestroyed?: number;
  iskLost?: number;
  soloKills?: number;
  dangerRatio?: number;
  gangRatio?: number;
}

/** Does this attacker / victim belong to the entity being looked up? */
const isEntity = (kind: EntityKind, id: number) => (p: Party) =>
  kind === "character" ? p.character_id === id : kind === "corporation" ? p.corporation_id === id : p.alliance_id === id;

export async function pilotIntel(ctx: Context, name: string, kind?: EntityKind) {
  const hits = await lookupName(ctx, name);
  const order: EntityKind[] = kind ? [kind] : ["character", "corporation", "alliance"];
  const k = order.find((x) => hits[x]);
  if (!k) throw new Error(`No ${kind ?? "character, corporation or alliance"} named "${name}" (the name must be exact).`);
  const entity = hits[k]!;
  const zkbPath = `${ZKB_KEY[k]}/${entity.id}/`;

  const [profile, stats, kills, losses] = await Promise.all([
    entityProfile(ctx, k, entity.id),
    ctx.zkb.get<ZkbStats | null>(`/stats/${zkbPath}`).catch(() => null),
    loadKillmails(ctx, `/kills/${zkbPath}`),
    loadKillmails(ctx, `/losses/${zkbPath}`),
  ]);

  const all = [...kills.killmails, ...losses.killmails];
  const sys = await systemInfos(ctx, all.map((km) => km.solar_system_id));
  const mine = isEntity(k, entity.id);
  const ownGroup = (p: Party) => (k === "alliance" ? p.alliance_id === entity.id : k === "corporation" ? p.corporation_id === entity.id : false);

  const shipsUsed = kills.killmails.map((km) => km.attackers.find(mine)?.ship_type_id);
  /** Groups seen next to the entity, counted once per killmail. */
  const fliesWith = kills.killmails.flatMap((km) => [
    ...new Set(km.attackers.filter((a) => a.character_id && !mine(a) && !ownGroup(a)).map(groupOf)),
  ]);
  const killedBy = losses.killmails.flatMap((km) => [...new Set(km.attackers.filter((a) => a.character_id).map(groupOf))]);

  const nm = await nameAll(ctx, [
    ...[...sys.values()].map((s) => s.region_id),
    ...all.flatMap((km) => [km.victim.ship_type_id, groupOf(km.victim), ...km.attackers.map(groupOf)]),
    ...shipsUsed,
    profile.corporation_id,
    profile.alliance_id,
  ]);
  const named = (rows: [number, number][], key: string) => rows.map(([id, count]) => ({ [key]: nm.get(id)!, count }));

  return {
    timezone: localTimeZone(),
    kind: k,
    name: entity.name,
    id: entity.id,
    zkillboard_url: `https://zkillboard.com/${k}/${entity.id}/`,
    profile: {
      ...profile,
      corporation: profile.corporation_id ? nm.get(profile.corporation_id) : undefined,
      alliance: profile.alliance_id ? nm.get(profile.alliance_id) : undefined,
    },
    totals: stats
      ? {
          ships_destroyed: stats.shipsDestroyed ?? 0,
          ships_lost: stats.shipsLost ?? 0,
          isk_destroyed: round(stats.iskDestroyed ?? 0, 0),
          isk_lost: round(stats.iskLost ?? 0, 0),
          solo_kills: stats.soloKills ?? 0,
          danger_ratio: stats.dangerRatio ?? null,
          gang_ratio: stats.gangRatio ?? null,
        }
      : null,
    kills: {
      count: kills.killmails.length,
      skipped: kills.skipped,
      ...timeSpan(kills.killmails),
      ...areaSummary(kills.killmails, sys, nm),
      median_attackers: median(kills.killmails.map((km) => km.attackers.length)),
      solo: kills.killmails.filter((km) => km.zkb.solo).length,
      victim_ships: named(topCounts(kills.killmails.map((km) => km.victim.ship_type_id)), "ship"),
      victim_groups: named(topCounts(kills.killmails.map((km) => groupOf(km.victim))), "group"),
      ...(k === "character" && { ships_used: named(topCounts(shipsUsed), "ship") }),
      flies_with: named(topCounts(fliesWith), "group"),
      recent: kills.killmails.slice(0, RECENT_ROWS).map((km) => ({
        time: km.killmail_time,
        time_local: toLocal(km.killmail_time),
        system: sys.get(km.solar_system_id)!.name,
        security: sys.get(km.solar_system_id)!.security,
        victim_ship: nm.get(km.victim.ship_type_id!) ?? null,
        victim_group: nm.get(groupOf(km.victim)!) ?? null,
        ...(k === "character" && { ship_used: nm.get(km.attackers.find(mine)?.ship_type_id!) ?? null }),
        attackers: km.attackers.length,
        value: round(km.zkb.totalValue ?? 0, 0),
        url: `https://zkillboard.com/kill/${km.killmail_id}/`,
      })),
    },
    losses: {
      count: losses.killmails.length,
      skipped: losses.skipped,
      ...timeSpan(losses.killmails),
      top_systems: areaSummary(losses.killmails, sys, nm).top_systems,
      ships_lost: named(topCounts(losses.killmails.map((km) => km.victim.ship_type_id)), "ship"),
      killed_by: named(topCounts(killedBy), "group"),
    },
    note: `From the latest ${ZKB_PAGE} kills and ${ZKB_PAGE} losses on zKillboard (fewer if there are fewer); totals are all-time. Groups are alliances, else corporations; flies_with and killed_by count killmails, not pilots${k === "character" ? "" : ", and flies_with leaves out the entity's own members"}.`,
  };
}

async function entityProfile(ctx: Context, kind: EntityKind, id: number) {
  if (kind === "character") {
    const { data } = await ctx.esi.request<{ corporation_id: number; alliance_id?: number; birthday: string; security_status?: number }>(
      `/characters/${id}`,
    );
    return {
      corporation_id: data.corporation_id,
      alliance_id: data.alliance_id,
      birthday: data.birthday,
      birthday_local: toLocal(data.birthday),
      security_status: data.security_status === undefined ? null : round(data.security_status, 1),
    };
  }
  if (kind === "corporation") {
    const { data } = await ctx.esi.request<{ ticker: string; member_count: number; alliance_id?: number }>(`/corporations/${id}`);
    return { corporation_id: undefined, alliance_id: data.alliance_id, ticker: data.ticker, member_count: data.member_count };
  }
  const { data } = await ctx.esi.request<{ ticker: string; date_founded: string }>(`/alliances/${id}`);
  return { corporation_id: undefined, alliance_id: undefined, ticker: data.ticker, founded: data.date_founded, founded_local: toLocal(data.date_founded) };
}

// ---- system_threat ----------------------------------------------------------------

/**
 * A kill inside one group: every player attacker flies for the victim's group
 * (practice fights, friendly duels, awoxing). Not a threat from outside.
 */
export function isInternal(km: Killmail): boolean {
  const victim = groupOf(km.victim);
  const players = km.attackers.filter((a) => a.character_id);
  return victim !== undefined && players.length > 0 && players.every((a) => groupOf(a) === victim);
}

/** Resolves the user's own corporation or alliance (exact name) to a party matcher. */
async function ownGroup(ctx: Context, name: string) {
  const hits = await lookupName(ctx, name);
  if (hits.alliance) return { name: hits.alliance.name, kind: "alliance" as const, has: (p: Party) => p.alliance_id === hits.alliance!.id };
  if (hits.corporation) {
    return { name: hits.corporation.name, kind: "corporation" as const, has: (p: Party) => p.corporation_id === hits.corporation!.id };
  }
  throw new Error(`No corporation or alliance named "${name}" (the name must be exact).`);
}

export async function systemThreat(ctx: Context, system: string, routesTo: string[] = [], myGroup?: string) {
  const hit = (await lookupName(ctx, system)).system;
  if (!hit) throw new Error(`No solar system named "${system}" (the name must be exact).`);
  const [here, mine] = await Promise.all([systemInfo(ctx, hit.id), myGroup ? ownGroup(ctx, myGroup) : null]);

  const [neighbours, sysKills, sysJumps, zkb, routes] = await Promise.all([
    Promise.all(
      here.stargates.map(async (g) => {
        const { data } = await ctx.esi.request<{ destination: { system_id: number } }>(`/universe/stargates/${g}`);
        return systemInfo(ctx, data.destination.system_id);
      }),
    ),
    ctx.esi.request<{ system_id: number; ship_kills: number; pod_kills: number; npc_kills: number }[]>("/universe/system_kills"),
    ctx.esi.request<{ system_id: number; ship_jumps: number }[]>("/universe/system_jumps"),
    loadKillmails(ctx, `/kills/solarSystemID/${hit.id}/`),
    jumpsTo(ctx, hit.id, routesTo.slice(0, MAX_ROUTES)),
  ]);

  const kms = zkb.killmails;
  const now = Date.now();
  const within = (days: number) => kms.filter((km) => now - Date.parse(km.killmail_time) <= days * 86_400_000);
  /** Player kills by someone outside the victim's group. */
  const pvp = (xs: Killmail[]) => xs.filter((km) => !km.zkb.npc && !isInternal(km));
  /** Player groups on each killmail other than the user's own, counted once per killmail. */
  const attackerGroups = (km: Killmail) => [
    ...new Set(km.attackers.filter((a) => a.character_id && !mine?.has(a)).map(groupOf)),
  ];
  const all30 = within(30);
  const recent30 = pvp(all30);
  const internal30 = all30.filter((km) => !km.zkb.npc && isInternal(km)).length;
  const byMine = (km: Killmail) => !!mine && km.attackers.some((a) => a.character_id && mine.has(a));
  const lossOfMine = (km: Killmail) => !!mine && mine.has(km.victim);
  /** Kills that threaten the user: not internal, and not made by the user's own group. */
  const hostile30 = recent30.filter((km) => !byMine(km) || lossOfMine(km));
  const myLosses30 = recent30.filter(lossOfMine);

  const nm = await nameAll(ctx, [
    here.region_id,
    ...kms.flatMap((km) => [km.victim.ship_type_id, groupOf(km.victim), ...km.attackers.map(groupOf)]),
  ]);
  const named = (rows: [number, number][], key: string) => rows.map(([id, count]) => ({ [key]: nm.get(id)!, count }));
  const k = sysKills.data.find((r) => r.system_id === hit.id);
  const j = sysJumps.data.find((r) => r.system_id === hit.id);

  return {
    timezone: localTimeZone(),
    system: here.name,
    id: hit.id,
    security: here.security,
    band: here.band,
    region: nm.get(here.region_id),
    zkillboard_url: `https://zkillboard.com/system/${hit.id}/`,
    gates: neighbours.map((n) => ({ system: n.name, security: n.security })),
    dead_end: neighbours.length === 1,
    last_hour: {
      ship_kills: k?.ship_kills ?? 0,
      pod_kills: k?.pod_kills ?? 0,
      npc_kills: k?.npc_kills ?? 0,
      ship_jumps: j?.ship_jumps ?? 0,
    },
    kills: {
      fetched: kms.length,
      skipped: zkb.skipped,
      ...timeSpan(kms),
      player_kills_24h: pvp(within(1)).length,
      player_kills_7d: pvp(within(7)).length,
      player_kills_30d: recent30.length,
      killed_by_npcs_30d: all30.filter((km) => km.zkb.npc).length,
      internal_kills_30d: internal30,
      ...(mine && {
        my_group: mine.name,
        by_my_group_30d: recent30.filter((km) => byMine(km) && !lossOfMine(km)).length,
        my_losses_30d: myLosses30.length,
        my_losses_by_30d: named(topCounts(myLosses30.flatMap(attackerGroups)), "group"),
      }),
      top_attacker_groups_30d: named(topCounts(hostile30.flatMap(attackerGroups)), "group"),
      victim_ships_30d: named(topCounts(hostile30.map((km) => km.victim.ship_type_id)), "ship"),
      victim_groups_30d: named(topCounts(hostile30.map((km) => groupOf(km.victim))), "group"),
      recent: kms.slice(0, RECENT_ROWS).map((km) => ({
        time: km.killmail_time,
        time_local: toLocal(km.killmail_time),
        victim_ship: nm.get(km.victim.ship_type_id!) ?? null,
        victim_group: nm.get(groupOf(km.victim)!) ?? null,
        by_npcs: !!km.zkb.npc,
        internal: !km.zkb.npc && isInternal(km),
        ...(mine && { by_my_group: byMine(km) && !lossOfMine(km), my_loss: lossOfMine(km) }),
        attacker_groups: topCounts(km.attackers.filter((a) => a.character_id).map(groupOf), 3).map(([id, n]) => ({ group: nm.get(id)!, pilots: n })),
        attackers: km.attackers.length,
        value: round(km.zkb.totalValue ?? 0, 0),
        url: `https://zkillboard.com/kill/${km.killmail_id}/`,
      })),
    },
    routes,
    note: `last_hour is ESI's rolling hour for the whole system. kills come from the latest ${ZKB_PAGE} killmails on zKillboard (structures and NPC-only kills included). player_kills_* leave out NPC-only kills and internal kills (every player attacker in the victim's own group: practice fights, duels). With my_group, top_attacker_groups / victim_* leave out kills by that group on outsiders and never list the group as an attacker, so they show only who threatens it. Groups are alliances, else corporations, counted once per killmail. Routes use the shortest path.`,
  };
}

async function jumpsTo(ctx: Context, fromId: number, names: string[]) {
  return Promise.all(
    names.map(async (name) => {
      const dest = (await lookupName(ctx, name).catch(() => null))?.system;
      if (!dest) return { to: name, error: "unknown system (the name must be exact)" };
      try {
        const { data } = await ctx.esi.request<number[]>(`/route/${fromId}/${dest.id}`, { query: { flag: "shortest" } });
        return { to: dest.name, jumps: data.length - 1 };
      } catch (err) {
        return { to: dest.name, error: (err as Error).message };
      }
    }),
  );
}

// ---- route_threat -----------------------------------------------------------------

/** Systems on a route whose zKillboard kills are fetched (one request each, 0.5 s apart). */
export const MAX_ROUTE_SCAN = 30;
export const MAX_AVOID = 20;
export const ROUTE_HOT_ROWS = 5;
/** Bare killmails fetched from ESI per system on a route. */
const ROUTE_HYDRATE = 20;
export type RoutePrefer = "shortest" | "secure" | "insecure";
const ROUTE_FLAGS: RoutePrefer[] = ["shortest", "secure", "insecure"];

export interface RouteOptions {
  prefer?: RoutePrefer;
  /** Exact system names the route must not pass through. */
  avoid?: string[];
  /** How far back to count zKillboard kills, 1–168 hours. */
  hours?: number;
  myGroup?: string;
}

async function routeIds(ctx: Context, from: number, to: number, flag: RoutePrefer, avoid: number[]) {
  const { data } = await ctx.esi.request<number[]>(`/route/${from}/${to}`, {
    query: { flag, avoid: avoid.length ? avoid.join(",") : undefined },
  });
  return data;
}

/**
 * Which route positions get a zKillboard lookup when the route is longer than `max`:
 * null-sec first, then low-sec, then high-sec; inside a band, the systems with the
 * most ESI kills in the last hour, then route order.
 */
export function scanOrder(rows: { band: "high" | "low" | "null"; lastHourKills: number }[], max = MAX_ROUTE_SCAN): Set<number> {
  const rank = { null: 0, low: 1, high: 2 };
  return new Set(
    rows
      .map((r, i) => ({ ...r, i }))
      .sort((a, b) => rank[a.band] - rank[b.band] || b.lastHourKills - a.lastHourKills || a.i - b.i)
      .slice(0, max)
      .map((r) => r.i),
  );
}

export async function routeThreat(ctx: Context, from: string, to: string, opts: RouteOptions = {}) {
  const prefer = opts.prefer ?? "shortest";
  const hours = Math.min(168, Math.max(1, Math.round(opts.hours ?? 24)));
  const system = async (name: string) => {
    const hit = (await lookupName(ctx, name)).system;
    if (!hit) throw new Error(`No solar system named "${name}" (the name must be exact).`);
    return hit;
  };
  const [a, b, avoid, mine] = await Promise.all([
    system(from),
    system(to),
    Promise.all((opts.avoid ?? []).slice(0, MAX_AVOID).map(system)),
    opts.myGroup ? ownGroup(ctx, opts.myGroup) : null,
  ]);
  if (a.id === b.id) throw new Error(`"${a.name}" is both the start and the destination; use intel with view="system" for one system.`);
  const avoidIds = avoid.map((s) => s.id);

  const [route, others, sysKills, sysJumps] = await Promise.all([
    routeIds(ctx, a.id, b.id, prefer, avoidIds).catch((err: Error) => {
      throw new Error(`No ${prefer} stargate route from ${a.name} to ${b.name}${avoid.length ? " with those systems avoided" : ""} (${err.message}).`);
    }),
    Promise.all(
      ROUTE_FLAGS.filter((f) => f !== prefer).map(async (f) => ({
        prefer: f,
        jumps: await routeIds(ctx, a.id, b.id, f, avoidIds).then((r) => r.length - 1, () => null),
      })),
    ),
    ctx.esi.request<{ system_id: number; ship_kills: number; pod_kills: number; npc_kills: number }[]>("/universe/system_kills"),
    ctx.esi.request<{ system_id: number; ship_jumps: number }[]>("/universe/system_jumps"),
  ]);

  const infos = await systemInfos(ctx, route);
  const killRow = new Map(sysKills.data.map((r) => [r.system_id, r]));
  const jumpRow = new Map(sysJumps.data.map((r) => [r.system_id, r.ship_jumps]));
  const lastHour = (id: number) => ({
    ship_kills: killRow.get(id)?.ship_kills ?? 0,
    pod_kills: killRow.get(id)?.pod_kills ?? 0,
    ship_jumps: jumpRow.get(id) ?? 0,
  });
  const scan = scanOrder(route.map((id) => ({ band: infos.get(id)!.band, lastHourKills: lastHour(id).ship_kills + lastHour(id).pod_kills })));

  const since = Date.now() - hours * 3_600_000;
  const lists = await Promise.all(
    route.map(async (id, i) => {
      if (!scan.has(i)) return null;
      try {
        const { killmails } = await loadKillmails(ctx, `/kills/solarSystemID/${id}/pastSeconds/${hours * 3600}/`, ROUTE_HYDRATE);
        // A full page means zKillboard has more kills in the window than it returned.
        return { kms: killmails.filter((km) => Date.parse(km.killmail_time) >= since), capped: killmails.length >= ZKB_PAGE };
      } catch {
        return null;
      }
    }),
  );

  const byMine = (km: Killmail) => !!mine && km.attackers.some((x) => x.character_id && mine.has(x));
  const lossOfMine = (km: Killmail) => !!mine && mine.has(km.victim);
  const pvp = (kms: Killmail[]) => kms.filter((km) => !km.zkb.npc && !isInternal(km));
  /** Player kills that threaten the traveller: not made by the user's own group on outsiders. */
  const hostile = (kms: Killmail[]) => pvp(kms).filter((km) => !byMine(km) || lossOfMine(km));
  const attackerGroups = (km: Killmail) => [...new Set(km.attackers.filter((x) => x.character_id && !mine?.has(x)).map(groupOf))];

  const allHostile = lists.flatMap((l) => (l ? hostile(l.kms) : []));
  const nm = await nameAll(ctx, allHostile.flatMap((km) => km.attackers.map(groupOf)));
  const named = (rows: [number, number][]) => rows.map(([id, count]) => ({ group: nm.get(id)!, count }));

  const systems = route.map((id, i) => {
    const s = infos.get(id)!;
    const kms = lists[i]?.kms ?? null;
    const threats = kms ? hostile(kms) : [];
    return {
      jump: i,
      system: s.name,
      security: s.security,
      band: s.band,
      last_hour: lastHour(id),
      /** null: not looked up on zKillboard (route too long, or the request failed). */
      kills: kms && {
        player_kills: threats.length,
        ...(lists[i]!.capped && { capped: true }),
        ...(threats.length > 0 && {
          pods: threats.filter((km) => km.victim.ship_type_id === 670 || km.victim.ship_type_id === 33328).length,
          value: round(threats.reduce((sum, km) => sum + (km.zkb.totalValue ?? 0), 0), 0),
          newest: threats[0].killmail_time,
          newest_local: toLocal(threats[0].killmail_time),
          top_attacker_groups: named(topCounts(threats.flatMap(attackerGroups), 3)),
          ...(mine && { my_losses: threats.filter(lossOfMine).length }),
          url: `https://zkillboard.com/system/${id}/`,
        }),
      },
    };
  });

  const bands = { high: 0, low: 0, null: 0 };
  for (const s of systems) bands[s.band]++;
  const lowest = systems.reduce((m, s) => (s.security < m.security ? s : m));
  const firstUnsafe = systems.find((s) => s.band !== "high");
  const hot = systems
    .filter((s) => s.kills && s.kills.player_kills > 0)
    .sort((x, y) => y.kills!.player_kills - x.kills!.player_kills || x.jump - y.jump)
    .slice(0, ROUTE_HOT_ROWS)
    .map((s) => ({ jump: s.jump, system: s.system, security: s.security, player_kills: s.kills!.player_kills }));

  return {
    timezone: localTimeZone(),
    from: a.name,
    to: b.name,
    prefer,
    avoided: avoid.map((s) => s.name),
    hours,
    ...(mine && { my_group: mine.name }),
    jumps: route.length - 1,
    other_routes: others,
    summary: {
      security_bands: bands,
      lowest_security: { system: lowest.system, security: lowest.security },
      first_low_or_null: firstUnsafe ? { jump: firstUnsafe.jump, system: firstUnsafe.system, security: firstUnsafe.security } : null,
      last_hour_kills: systems.reduce((sum, s) => sum + s.last_hour.ship_kills + s.last_hour.pod_kills, 0),
      player_kills: allHostile.length,
      systems_checked: lists.filter((l) => l !== null).length,
      systems_not_checked: lists.filter((l) => l === null).length,
      hot_systems: hot,
      top_attacker_groups: named(topCounts(allHostile.flatMap(attackerGroups))),
    },
    systems,
    note: `Stargate route from ESI (${prefer}); jump 0 is the start. last_hour is ESI's rolling hour per system. kills come from zKillboard for the last ${hours} h, at most ${ZKB_PAGE} killmails per system (capped: true where there were more, so the count is a minimum): player_kills leave out NPC-only kills and internal kills (every player attacker in the victim's own group)${mine ? `, and kills by ${mine.name} on outsiders` : ""}. On routes over ${MAX_ROUTE_SCAN} systems only ${MAX_ROUTE_SCAN} are looked up (null-sec, then low-sec, then the busiest high-sec); the rest have kills: null. Groups are alliances, else corporations, counted once per killmail. Past kills show where camps tend to sit, not who is on the gate now. other_routes gives the jump count of the other route preferences.`,
  };
}
