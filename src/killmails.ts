import type { CharacterRecord, Scope } from "./config.js";
import { type Party, groupOf, nameAll, systemInfos } from "./intel.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, type JitaQuote, authOpts, jitaQuotes, perCharacter, requireScope, round } from "./tools.js";

/**
 * The characters' own kills and losses (read-only, esi-killmails.read_killmails.v1):
 *
 *   GET /characters/{id}/killmails/recent    id + hash of the character's recent killmails
 *   GET /killmails/{id}/{hash}               one killmail (public, never changes)
 *   GET /markets/{region}/orders             Jita prices for the value of a loss (public)
 *
 * ESI only tells kills and losses apart once a killmail is fetched, so at most
 * MAX_KILLMAIL_FETCH of the newest ones are looked at per character.
 */

export const KILLMAILS_SCOPE: Scope = "esi-killmails.read_killmails.v1";
export const KILLMAIL_KINDS = ["all", "losses", "kills"] as const;
export type KillmailKind = (typeof KILLMAIL_KINDS)[number];
export const DEFAULT_KILLMAIL_DAYS = 30;
export const MAX_KILLMAIL_DAYS = 90;
export const DEFAULT_KILLMAILS = 10;
export const MAX_KILLMAILS = 50;
/** Killmails fetched per character and call, newest first. */
export const MAX_KILLMAIL_FETCH = 100;
const FETCH_BATCH = 20;

interface KillmailRef {
  killmail_id: number;
  killmail_hash: string;
}

interface Item {
  item_type_id: number;
  flag?: number;
  quantity_destroyed?: number;
  quantity_dropped?: number;
  /** 2 marks a blueprint copy. */
  singleton?: number;
  /** Contents of a container. */
  items?: Item[];
}

interface EsiKillmail {
  killmail_id: number;
  killmail_time: string;
  solar_system_id: number;
  victim: Party & { items?: Item[]; damage_taken?: number };
  attackers: Party[];
}

export type Slot = "high" | "mid" | "low" | "rig" | "subsystem" | "drone" | "implant" | "cargo";

/** Where an item was, from its inventory flag: a fitting slot, the drone or fighter bay, the pod's implants, else a hold. */
export function slotOf(flag: number | undefined): Slot {
  const f = flag ?? -1;
  if (f >= 27 && f <= 34) return "high";
  if (f >= 19 && f <= 26) return "mid";
  if (f >= 11 && f <= 18) return "low";
  if (f >= 92 && f <= 99) return "rig";
  if (f >= 125 && f <= 132) return "subsystem";
  if (f === 87 || (f >= 158 && f <= 163)) return "drone";
  if (f === 89) return "implant";
  return "cargo";
}

interface Line {
  type_id: number;
  slot: Slot;
  dropped: number;
  destroyed: number;
  copy: boolean;
}

/** Every item of the wreck, containers opened; one line per type, slot and blueprint-copy flag. */
export function itemLines(items: Item[] | undefined): Line[] {
  const lines = new Map<string, Line>();
  const walk = (list: Item[] | undefined, parentSlot?: Slot) => {
    for (const it of Array.isArray(list) ? list : []) {
      if (!it || typeof it.item_type_id !== "number") continue;
      const slot = parentSlot ?? slotOf(it.flag);
      const copy = it.singleton === 2;
      const key = `${it.item_type_id}:${slot}:${copy}`;
      const line = lines.get(key) ?? { type_id: it.item_type_id, slot, dropped: 0, destroyed: 0, copy };
      line.dropped += it.quantity_dropped ?? 0;
      line.destroyed += it.quantity_destroyed ?? 0;
      lines.set(key, line);
      walk(it.items, slot === "cargo" || slot === "drone" || slot === "implant" ? slot : "cargo");
    }
  };
  walk(items);
  return [...lines.values()];
}

export interface KillmailOptions {
  character?: string;
  kind?: KillmailKind;
  days?: number;
  /** Rows per character, newest first. */
  limit?: number;
  now?: number;
}

const unitPrice = (q: JitaQuote | Error | undefined) => (q && !(q instanceof Error) ? (q.sell_min ?? q.buy_max) : null);

async function loadRecent(ctx: Context, c: CharacterRecord, kind: KillmailKind, cutoff: number, limit: number) {
  const refs = (await ctx.esi.getAllPages<KillmailRef>(`/characters/${c.id}/killmails/recent`, authOpts(ctx, c)))
    .filter((r) => r && typeof r.killmail_id === "number" && typeof r.killmail_hash === "string")
    .sort((a, b) => b.killmail_id - a.killmail_id);
  const kept: { km: EsiKillmail; loss: boolean }[] = [];
  let failed = 0;
  let fetched = 0;
  let reachedCutoff = false;
  // Ids rise with time, so the walk can stop at the first killmail older than the window.
  scan: for (let i = 0; i < refs.length && fetched < MAX_KILLMAIL_FETCH; i += FETCH_BATCH) {
    const batch = refs.slice(i, Math.min(i + FETCH_BATCH, MAX_KILLMAIL_FETCH));
    fetched += batch.length;
    const mails = await Promise.all(
      batch.map((r) =>
        ctx.esi.request<EsiKillmail>(`/killmails/${r.killmail_id}/${r.killmail_hash}`).then(
          (x) => x.data,
          () => null,
        ),
      ),
    );
    for (const km of mails) {
      if (!km || !km.victim || !Array.isArray(km.attackers)) {
        failed++;
        continue;
      }
      if ((Date.parse(km.killmail_time) || 0) < cutoff) {
        reachedCutoff = true;
        break scan;
      }
      const loss = km.victim.character_id === c.id;
      if ((kind === "losses" && !loss) || (kind === "kills" && loss)) continue;
      kept.push({ km, loss });
      if (kept.length >= limit) break scan;
    }
  }
  kept.sort((a, b) => b.km.killmail_time.localeCompare(a.km.killmail_time));
  return { kept, failed, notChecked: reachedCutoff || kept.length >= limit ? 0 : Math.max(refs.length - fetched, 0) };
}

export async function killmails(ctx: Context, opts: KillmailOptions = {}) {
  const kind = opts.kind ?? "all";
  const days = Math.min(Math.max(Math.trunc(opts.days ?? DEFAULT_KILLMAIL_DAYS), 1), MAX_KILLMAIL_DAYS);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_KILLMAILS), 1), MAX_KILLMAILS);
  const cutoff = (opts.now ?? Date.now()) - days * 86_400_000;

  const characters = await perCharacter(ctx, opts.character, async (c) => {
    requireScope(c, KILLMAILS_SCOPE);
    const { kept, failed, notChecked } = await loadRecent(ctx, c, kind, cutoff, limit);
    const lines = new Map(kept.filter((k) => k.loss).map(({ km }) => [km.killmail_id, itemLines(km.victim.items)]));

    const parties = kept.flatMap(({ km }) => [km.victim, ...km.attackers]);
    const priced = kept.filter((k) => k.loss).flatMap(({ km }) => [km.victim.ship_type_id, ...lines.get(km.killmail_id)!.filter((l) => !l.copy).map((l) => l.type_id)]);
    const [names, systems, quotes] = await Promise.all([
      nameAll(ctx, [
        ...parties.flatMap((p) => [p.character_id, p.corporation_id, p.alliance_id, p.faction_id, p.ship_type_id]),
        ...[...lines.values()].flatMap((ls) => ls.map((l) => l.type_id)),
      ]),
      systemInfos(ctx, kept.map(({ km }) => km.solar_system_id)),
      jitaQuotes(ctx, priced.filter((id): id is number => typeof id === "number")),
    ]);
    const name = (id: number | undefined) => (id === undefined ? null : (names.get(id) ?? `#${id}`));

    const rows = kept.map(({ km, loss }) => {
      const sys = systems.get(km.solar_system_id);
      const final = km.attackers.find((a) => a.final_blow) ?? km.attackers[0];
      const base = {
        killmail_id: km.killmail_id,
        kind: loss ? ("loss" as const) : ("kill" as const),
        time: km.killmail_time,
        time_local: toLocal(km.killmail_time),
        ship: name(km.victim.ship_type_id) ?? "?",
        system: sys?.name ?? `#${km.solar_system_id}`,
        security: sys?.security ?? null,
        attackers: km.attackers.length,
        url: `https://zkillboard.com/kill/${km.killmail_id}/`,
      };
      if (!loss) {
        const me = km.attackers.find((a) => a.character_id === c.id);
        return {
          ...base,
          victim: name(km.victim.character_id),
          victim_group: name(groupOf(km.victim)),
          own_ship: name(me?.ship_type_id),
          final_blow: me?.final_blow === true,
        };
      }

      const mine = lines.get(km.killmail_id)!;
      const unpriced = new Set<string>();
      const value = (typeId: number | undefined, quantity: number) => {
        if (typeId === undefined || !quantity) return 0;
        const price = unitPrice(quotes.get(typeId));
        if (price === null) unpriced.add(name(typeId)!);
        return (price ?? 0) * quantity;
      };
      const shipValue = value(km.victim.ship_type_id, 1);
      let dropped = 0;
      let destroyed = 0;
      for (const l of mine) {
        if (l.copy) continue; // a blueprint copy has no market price
        dropped += value(l.type_id, l.dropped);
        destroyed += value(l.type_id, l.destroyed);
      }
      const list = (slot: Slot) =>
        mine
          .filter((l) => l.slot === slot)
          .map((l) => ({ item: name(l.type_id)! + (l.copy ? " (copy)" : ""), quantity: l.dropped + l.destroyed, ...(l.dropped > 0 && { dropped: l.dropped }) }))
          .sort((a, b) => a.item.localeCompare(b.item));
      const drones = list("drone");
      const implants = list("implant");
      const cargo = list("cargo");
      return {
        ...base,
        final_blow: {
          pilot: name(final?.character_id),
          ship: name(final?.ship_type_id),
          group: name(final ? groupOf(final) : undefined),
        },
        estimated_value: round(shipValue + dropped + destroyed),
        ship_value: round(shipValue),
        dropped_value: round(dropped),
        ...(unpriced.size > 0 && { unpriced: [...unpriced].sort() }),
        fitted: { high: list("high"), mid: list("mid"), low: list("low"), rig: list("rig"), subsystem: list("subsystem") },
        ...(drones.length > 0 && { drones }),
        ...(implants.length > 0 && { implants }),
        ...(cargo.length > 0 && { cargo }),
      };
    });

    const losses = rows.filter((r) => r.kind === "loss");
    return {
      count: rows.length,
      kills: rows.length - losses.length,
      losses: losses.length,
      lost_value: round(losses.reduce((a, r) => a + ("estimated_value" in r ? r.estimated_value : 0), 0)),
      ...(failed > 0 && { killmails_not_loaded: failed }),
      ...(notChecked > 0 && { older_not_checked: notChecked }),
      killmails: rows,
    };
  });

  return {
    timezone: localTimeZone(),
    kind,
    days,
    limit,
    note:
      "Newest first. A loss lists what was fitted (charges loaded in a module are listed in its slot group), the drone bay, the pod's implants and the holds; dropped is the part that could be looted. " +
      "estimated_value prices the hull and every item at the lowest Jita 4-4 sell price (highest buy order when nothing is on sale) as of now, not at the time of the loss; " +
      "blueprint copies count as 0 and items without Jita orders are named in unpriced. Kills on which the character was not the victim carry no value.",
    characters,
  };
}
