import { getAccessToken } from "./auth.js";
import { PROFILE_SCOPES, type CharacterRecord, loadConfig } from "./config.js";
import { EsiClient } from "./esi.js";
import { NameResolver } from "./names.js";
import { RefClient } from "./ref.js";
import { ZkbClient } from "./zkb.js";

export const THE_FORGE_REGION_ID = 10000002;
export const JITA_44_STATION_ID = 60003760; // Jita IV - Moon 4 - Caldari Navy Assembly Plant
/** PLEX trades only on a global market, which ESI exposes as its own region. */
export const PLEX_TYPE_ID = 44992;
export const PLEX_REGION_ID = 19000001;

export interface Context {
  esi: EsiClient;
  names: NameResolver;
  /** Public killmail data (no login). */
  zkb: ZkbClient;
  /** Static blueprint data from EVE Ref (no login). */
  ref: RefClient;
  /** Lists logged-in characters (non-secret index). */
  characters: () => Promise<CharacterRecord[]>;
  token: (characterId: number) => Promise<string>;
}

export function createContext(): Context {
  const esi = new EsiClient();
  return {
    esi,
    names: new NameResolver(esi),
    zkb: new ZkbClient(),
    ref: new RefClient(),
    characters: async () => (await loadConfig()).characters,
    token: (id) => getAccessToken(id),
  };
}

/** Rounds to `digits` decimals (ISK values, percentages, hours). */
export const round = (x: number, digits = 2) => Math.round(x * 10 ** digits) / 10 ** digits;

/** Hours from now until an ISO timestamp, one decimal. */
export const hoursUntil = (iso: string, now = Date.now()) => round((Date.parse(iso) - now) / 3_600_000, 1);

// ---- Jita order book / prices (by type_id) -----------------------------------------

export interface MarketOrder {
  order_id: number;
  type_id: number;
  location_id: number;
  price: number;
  is_buy_order: boolean;
  volume_remain: number;
  /** Smallest amount the order trades at once. */
  min_volume?: number;
  /** Buy orders: "station", "solarsystem", "region" or a number of jumps ("1" ... "40"). */
  range?: string;
  system_id?: number;
}

export interface JitaQuote {
  sell_min: number | null;
  sell_volume_at_min: number;
  sell_orders: number;
  buy_max: number | null;
  buy_volume_at_max: number;
  buy_orders: number;
  note?: string;
}

export interface JitaPrice extends JitaQuote {
  query: string;
  type_id: number;
  name: string;
}

/** Region whose order book and history apply to a type: The Forge, or the global market for PLEX. */
export const marketRegionId = (typeId: number) => (typeId === PLEX_TYPE_ID ? PLEX_REGION_ID : THE_FORGE_REGION_ID);

/**
 * Public orders for one type in one region (buy and sell). Orders in player structures
 * are included only when the structure's market is public. The ESI client caches each
 * region / type pair for as long as ESI allows (5 minutes).
 */
export const regionOrderBook = (ctx: Context, regionId: number, typeId: number): Promise<MarketOrder[]> =>
  ctx.esi.getAllPages<MarketOrder>(`/markets/${regionId}/orders`, { query: { order_type: "all", type_id: typeId } });

/**
 * All The Forge orders for one type, and the subset at Jita 4-4. For PLEX both are the
 * whole global PLEX market: its orders can be filled from any station.
 */
export async function jitaOrderBook(ctx: Context, typeId: number): Promise<{ region: MarketOrder[]; jita: MarketOrder[] }> {
  const region = await regionOrderBook(ctx, marketRegionId(typeId), typeId);
  const jita = region.filter((o) => o.type_id === typeId && (typeId === PLEX_TYPE_ID || o.location_id === JITA_44_STATION_ID));
  return { region, jita };
}

/** Best sell / buy at Jita 4-4 for one type id. */
export async function jitaQuote(ctx: Context, typeId: number): Promise<JitaQuote> {
  const { region, jita } = await jitaOrderBook(ctx, typeId);
  const sells = jita.filter((o) => !o.is_buy_order);
  const buys = jita.filter((o) => o.is_buy_order);
  const sellMin = sells.length ? Math.min(...sells.map((o) => o.price)) : null;
  const buyMax = buys.length ? Math.max(...buys.map((o) => o.price)) : null;
  const sum = (xs: MarketOrder[], p: number | null) =>
    xs.filter((o) => o.price === p).reduce((a, o) => a + o.volume_remain, 0);
  return {
    sell_min: sellMin,
    sell_volume_at_min: sum(sells, sellMin),
    sell_orders: sells.length,
    buy_max: buyMax,
    buy_volume_at_max: sum(buys, buyMax),
    buy_orders: buys.length,
    ...(typeId === PLEX_TYPE_ID
      ? { note: jita.length ? "Best prices on the global PLEX market (PLEX has no separate Jita price)." : "No orders on the global PLEX market." }
      : jita.length === 0 && {
          note: region.length
            ? "No orders at Jita 4-4 (orders exist elsewhere in The Forge)."
            : "No market orders in The Forge (item may be untradeable).",
        }),
  };
}

/**
 * Quotes for many type ids, one order-book request per distinct type. A failing
 * type maps to an Error instead of failing the whole batch.
 */
export async function jitaQuotes(ctx: Context, typeIds: number[]): Promise<Map<number, JitaQuote | Error>> {
  const unique = [...new Set(typeIds)];
  const quotes = await Promise.all(
    unique.map((id) => jitaQuote(ctx, id).catch((err: unknown) => (err instanceof Error ? err : new Error(String(err))))),
  );
  return new Map(unique.map((id, i) => [id, quotes[i]]));
}

export async function jitaPrices(ctx: Context, names: string[]) {
  const resolved = await ctx.names.typeIds(names);
  const unresolved = [...resolved].filter(([, v]) => !v).map(([k]) => k);

  const prices = await Promise.all(
    [...resolved]
      .filter((e): e is [string, { id: number; name: string }] => e[1] !== null)
      .map(async ([query, t]): Promise<JitaPrice> => ({ query, type_id: t.id, name: t.name, ...(await jitaQuote(ctx, t.id)) })),
  );

  return { station: "Jita IV - Moon 4 - Caldari Navy Assembly Plant", station_id: JITA_44_STATION_ID, prices, unresolved };
}

// ---- character lookup ------------------------------------------------------------

export async function findCharacters(ctx: Context, name?: string): Promise<CharacterRecord[]> {
  const all = await ctx.characters();
  if (!all.length) throw new Error(
      'No characters logged in. Call the `setup` tool with action "login" (a browser opens for the EVE sign-in), or run `npx eve-wingman` in a terminal. Once per character.',
    );
  if (!name) return all;
  const q = name.trim().toLowerCase();
  const exact = all.filter((c) => c.name.toLowerCase() === q);
  if (exact.length) return exact;
  const partial = all.filter((c) => c.name.toLowerCase().includes(q));
  if (partial.length === 1) return partial;
  throw new Error(
    `${partial.length ? "Ambiguous" : "Unknown"} character "${name}". Logged in: ${all.map((c) => c.name).join(", ")}`,
  );
}

/** Throws (without touching the network) when the character's token lacks `scope`. */
export function requireScope(character: CharacterRecord, scope: string): void {
  if (!character.scopes.includes(scope)) {
    const pi: readonly string[] = PROFILE_SCOPES.pi;
    // A PI-only login gets no further by repeating it: the profile does not ask for the scope.
    const piOnly = character.scopes.length > 0 && !pi.includes(scope) && character.scopes.every((s) => pi.includes(s));
    throw new Error(
      `Character ${character.name} is missing the ${scope} scope. ` +
        (piOnly ? "If this installation uses the pi profile, run `eve-wingman setup --profile full` first. " : "") +
        "Run `eve-wingman login` again for this character.",
    );
  }
}

/** Request options for an authenticated, per-character ESI call. */
export const authOpts = (ctx: Context, c: CharacterRecord) => ({ token: () => ctx.token(c.id), authKey: c.id });

/**
 * Runs `fn` for every selected character; an error for one character is
 * returned as `{ character, error }` and does not affect the others.
 */
export async function perCharacter<T extends object>(
  ctx: Context,
  character: string | undefined,
  fn: (c: CharacterRecord) => Promise<T>,
): Promise<Array<({ character: string } & T) | { character: string; error: string }>> {
  const chars = await findCharacters(ctx, character);
  return Promise.all(
    chars.map(async (c) => {
      try {
        return { character: c.name, ...(await fn(c)) };
      } catch (err) {
        return { character: c.name, error: (err as Error).message ?? String(err) };
      }
    }),
  );
}

// ---- character_skills ------------------------------------------------------------

interface SkillsResponse {
  skills: { skill_id: number; trained_skill_level: number; active_skill_level: number; skillpoints_in_skill: number }[];
  total_sp: number;
  unallocated_sp?: number;
}

export async function characterSkills(ctx: Context, character: string, filter?: string) {
  const [c] = await findCharacters(ctx, character);
  const { data } = await ctx.esi.request<SkillsResponse>(`/characters/${c.id}/skills`, authOpts(ctx, c));
  const names = await ctx.names.names(data.skills.map((s) => s.skill_id));
  const q = filter?.trim().toLowerCase();
  const skills = data.skills
    .map((s) => ({
      name: names.get(s.skill_id)!,
      level: s.trained_skill_level,
      active_level: s.active_skill_level,
      skillpoints: s.skillpoints_in_skill,
    }))
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    character: c.name,
    total_sp: data.total_sp,
    unallocated_sp: data.unallocated_sp ?? 0,
    filter: filter ?? null,
    count: skills.length,
    skills,
  };
}
