import type { CharacterRecord, Scope } from "./config.js";
import { type Context, authOpts, perCharacter, requireScope, round } from "./tools.js";

/**
 * Loyalty points and NPC standings (read-only):
 *
 *   GET /characters/{id}/loyalty/points   esi-characters.read_loyalty.v1
 *   GET /characters/{id}/standings        esi-characters.read_standings.v1
 *   GET /characters/{id}/skills           esi-skills.read_skills.v1   (Connections / Diplomacy, optional)
 */

export const STANDING_SCOPE: Record<"loyalty" | "standings" | "skills", Scope> = {
  loyalty: "esi-characters.read_loyalty.v1",
  standings: "esi-characters.read_standings.v1",
  skills: "esi-skills.read_skills.v1",
};

export const CONNECTIONS = 3359;
export const DIPLOMACY = 3357;

/** Minimum effective standing (agent, its corporation or its faction) for each agent level. */
export const MISSION_LEVEL_STANDING: [level: number, min: number][] = [
  [5, 7.0],
  [4, 5.0],
  [3, 3.0],
  [2, 1.0],
  [1, -2.0],
];

/**
 * Effective standing after social skills: Connections raises positive standings,
 * Diplomacy raises negative ones, each by 4% per level of the distance to 10.
 */
export function effectiveStanding(raw: number, connections: number, diplomacy: number): number {
  const level = raw > 0 ? connections : raw < 0 ? diplomacy : 0;
  return round(raw + (10 - raw) * 0.04 * level);
}

/** Highest agent level this standing unlocks on its own (0 = below -2, agents refuse). */
export function missionLevel(standing: number): number {
  for (const [level, min] of MISSION_LEVEL_STANDING) {
    if (level === 1 ? standing > min : standing >= min) return level;
  }
  return 0;
}

/** Non-zero LP balances of one character. */
export async function loyaltyRows(ctx: Context, c: CharacterRecord) {
  requireScope(c, STANDING_SCOPE.loyalty);
  const { data } = await ctx.esi.request<{ corporation_id: number; loyalty_points: number }[]>(
    `/characters/${c.id}/loyalty/points`,
    authOpts(ctx, c),
  );
  return data.filter((r) => r.loyalty_points > 0);
}

// ---- loyalty_points ----------------------------------------------------------------

export async function loyaltyPoints(ctx: Context, character?: string) {
  const characters = await perCharacter(ctx, character, async (c) => {
    const rows = await loyaltyRows(ctx, c);
    const names = await ctx.names.names(rows.map((r) => r.corporation_id));
    const corporations = rows
      .map((r) => ({ corporation: names.get(r.corporation_id)!, loyalty_points: r.loyalty_points }))
      .sort((a, b) => b.loyalty_points - a.loyalty_points);
    return { total_lp: corporations.reduce((s, r) => s + r.loyalty_points, 0), corporations };
  });

  // Same corporation across characters (LP stays with each character; this is only a sum).
  const byCorp = new Map<string, number>();
  for (const c of characters) {
    if (!("corporations" in c)) continue;
    for (const r of c.corporations) byCorp.set(r.corporation, (byCorp.get(r.corporation) ?? 0) + r.loyalty_points);
  }
  return {
    characters,
    totals_by_corporation: [...byCorp]
      .map(([corporation, loyalty_points]) => ({ corporation, loyalty_points }))
      .sort((a, b) => b.loyalty_points - a.loyalty_points),
  };
}

// ---- standings ---------------------------------------------------------------------

interface StandingRow {
  from_id: number;
  from_type: "agent" | "npc_corp" | "faction";
  standing: number;
}

export async function standings(ctx: Context, character?: string) {
  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, STANDING_SCOPE.standings);
    const hasSkills = c.scopes.includes(STANDING_SCOPE.skills);
    const [{ data }, skills] = await Promise.all([
      ctx.esi.request<StandingRow[]>(`/characters/${c.id}/standings`, authOpts(ctx, c)),
      hasSkills
        ? ctx.esi
            .request<{ skills: { skill_id: number; active_skill_level: number }[] }>(`/characters/${c.id}/skills`, authOpts(ctx, c))
            .then((r) => r.data.skills)
        : null,
    ]);
    const lvl = (id: number) => skills?.find((s) => s.skill_id === id)?.active_skill_level ?? 0;
    const connections = lvl(CONNECTIONS);
    const diplomacy = lvl(DIPLOMACY);
    const names = await ctx.names.names(data.map((r) => r.from_id));

    const rows = (type: StandingRow["from_type"]) =>
      data
        .filter((r) => r.from_type === type)
        .map((r) => {
          const effective = effectiveStanding(r.standing, connections, diplomacy);
          return {
            name: names.get(r.from_id)!,
            standing: round(r.standing),
            effective,
            max_agent_level: missionLevel(effective),
          };
        })
        .sort((a, b) => b.effective - a.effective);

    return {
      connections_level: connections,
      diplomacy_level: diplomacy,
      ...(!hasSkills && { skills_note: `${STANDING_SCOPE.skills} missing; Connections and Diplomacy assumed to be 0` }),
      factions: rows("faction"),
      corporations: rows("npc_corp"),
      agents: rows("agent"),
    };
  });
  return {
    note:
      "effective = standing after Connections (positive) / Diplomacy (negative). An agent offers missions of its level when the effective standing toward the agent, its corporation or its faction reaches the threshold (L2 1.0, L3 3.0, L4 5.0, L5 7.0) and none of them is -2 or lower. max_agent_level applies that threshold to one row alone.",
    characters,
  };
}
