import { z } from "zod";
import { MAX_AVOID, MAX_ROUTES, pilotIntel, routeThreat, systemThreat } from "../../intel.js";
import { type ToolGroup, view } from "../define.js";

const myGroup = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe("The user's own corporation or alliance (exact name): its kills on outsiders are not counted as threats and its own losses are reported separately");

/** Public PvP intel from zKillboard and ESI: no login. */
export const intel: ToolGroup = {
  name: "intel",
  title: "PvP intel: pilot, system and route threat",
  intro: "Public PvP intel from zKillboard and ESI, no login needed: who a pilot or group is, how dangerous a solar system is, and how dangerous a route is.",
  views: {
    pilot: view({
      access: "public",
      legacyName: "pilot_intel",
      title: "Pilot / group intel (zKillboard)",
      description:
        "Public PvP profile of a character, corporation or alliance from zKillboard and ESI: corp / alliance, security status, all-time kills, losses, ISK and danger ratio; from the latest kills, where they hunt (regions, systems, high / low / null), what they kill, ships they fly, groups they fly with, typical fleet size and the last kills; from the latest losses, who kills them. Use it to judge whether someone seen in local is a threat. Names must be exact (case-insensitive).",
      args: {
        name: z.string().min(3).max(100).describe('Exact character, corporation or alliance name, e.g. "Izumi Yassavi"'),
        kind: z.enum(["character", "corporation", "alliance"]).optional().describe("Which kind the name is; omit to try character, then corporation, then alliance"),
      },
      run: (ctx, a) => pilotIntel(ctx, a.name, a.kind),
    }),
    system: view({
      access: "public",
      legacyName: "system_threat",
      title: "Solar system threat",
      description:
        "How dangerous a solar system is right now: security, region, stargates (dead_end when only one), ESI ship / pod / NPC kills and jumps in the last hour, and from zKillboard's latest kills there: player kills in the last 24 h / 7 d / 30 d, which groups do the killing, what gets killed, and the last kills. With routes_to, the shortest jump count to those systems (e.g. a hostile group's home). Names must be exact (case-insensitive).",
      args: {
        system: z.string().min(1).max(100).describe('Exact solar system name, e.g. "Ussad"'),
        routes_to: z.array(z.string().min(1).max(100)).max(MAX_ROUTES).optional().describe(`Up to ${MAX_ROUTES} other systems to count jumps to (shortest route)`),
        my_group: myGroup,
      },
      run: (ctx, a) => systemThreat(ctx, a.system, a.routes_to, a.my_group),
    }),
    route: view({
      access: "public",
      legacyName: "route_threat",
      title: "Route threat",
      description:
        "How dangerous a trip is: the stargate route between two solar systems (shortest, secure or insecure; systems can be avoided) and, for every system on it, security, ESI kills and jumps in the last hour and zKillboard player kills in the last `hours` (default 24) with who did the killing. The summary lists the hot systems, the first low / null-sec system, the groups killing along the route and the jump count of the other route preferences. Use it before hauling or moving a ship. Names must be exact (case-insensitive).",
      args: {
        from: z.string().min(1).max(100).describe('Exact name of the starting solar system, e.g. "Jita"'),
        to: z.string().min(1).max(100).describe("Exact name of the destination solar system"),
        prefer: z.enum(["shortest", "secure", "insecure"]).optional().describe("Route preference as in the game's autopilot: shortest (default), secure (prefer high-sec) or insecure (prefer low / null-sec)"),
        avoid: z.array(z.string().min(1).max(100)).max(MAX_AVOID).optional().describe(`Up to ${MAX_AVOID} solar systems the route must not pass through`),
        hours: z.number().int().min(1).max(168).optional().describe("How far back to count zKillboard kills, 1-168 hours (default 24)"),
        my_group: myGroup,
      },
      run: (ctx, a) => routeThreat(ctx, a.from, a.to, { prefer: a.prefer, avoid: a.avoid, hours: a.hours, myGroup: a.my_group }),
    }),
  },
};
