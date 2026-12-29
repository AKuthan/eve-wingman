/** MCP prompts: ready-made routines that chain the read-only tools. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export const PROMPT_NAMES = ["pi_round", "undock_brief", "weekly_review"] as const;

const user = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });

const CLOSING = "Use only the eve-wingman tools (they are read-only), quote the _local times, and answer in the language I write in. Keep it short: a list I can act on, no raw JSON.";

const who = (character?: string) => (character?.trim() ? `for the character "${character.trim()}"` : "for all my logged-in characters");
const characterArgs = (character?: string) => (character?.trim() ? `, character="${character.trim()}"` : "");

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "pi_round",
    {
      title: "PI round",
      description: "Plans a Planetary Interaction round: which extractors expired or are about to, which storage is full or filling up, and what to haul from where.",
      argsSchema: { character: z.string().optional().describe("Character name; omit for all logged-in characters") },
    },
    ({ character }) =>
      user(
        [
          `Plan my PI round ${who(character)}.`,
          `1. Call pi with view="expiring", within_hours=24${characterArgs(character)}: extractors that have expired or expire within a day, and idle colonies.`,
          `2. Call pi with view="forecast"${characterArgs(character)}: storage that is full now or gets full within a day, and anything being lost.`,
          `3. Call pi with view="colonies", with_value=true${characterArgs(character)}: what is stored on the planets that need a visit and what it is worth at Jita.`,
          "Then give me one list ordered by urgency, grouped by character and system: planet, what to do there (restart the extractor, empty the launchpad, both), what to haul and its volume in m3 and Jita value. Finish with the planets that can wait and when each one next needs a visit.",
          CLOSING,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "undock_brief",
    {
      title: "Pre-undock threat brief",
      description: "Threat brief for a trip before undocking: activity around your characters, the route system by system, and who is doing the killing.",
      argsSchema: {
        from: z.string().describe('Exact name of the starting solar system, e.g. "Jita"'),
        to: z.string().describe("Exact name of the destination solar system"),
        my_group: z.string().optional().describe("Your own corporation or alliance (exact name), so its kills are not counted as threats"),
      },
    },
    ({ from, to, my_group }) => {
      const mine = my_group?.trim() ? `, my_group="${my_group.trim()}"` : "";
      return user(
        [
          `Give me a threat brief before I undock and fly from ${from} to ${to}.`,
          "1. Call radar_check: where my characters are and recent kills near them. If it fails (no chat logs), say so and go on.",
          `2. Call intel with view="route", from="${from}", to="${to}"${mine}: the route, its hot systems and the first low / null-sec system. Note the jump count of the secure route.`,
          `3. For at most the two hottest systems on the route, call intel with view="system"${mine}.`,
          '4. For at most the two groups or pilots doing most of the killing, call intel with view="pilot": what they fly, their usual fleet size and where they hunt.',
          'Then tell me: a one-line verdict (go, go with care, wait, or take another route), the systems to watch with the reason, who is hunting and in what, and a safer alternative if there is one (the secure route, or systems to pass to "avoid").',
          CLOSING,
        ].join("\n"),
      );
    },
  );

  server.registerPrompt(
    "weekly_review",
    {
      title: "Weekly income and orders review",
      description: "Reviews the last days of trading: income and expenses, what sold, market orders that were outbid, open contracts and industry jobs ready for delivery.",
      argsSchema: {
        character: z.string().optional().describe("Character name; omit for all logged-in characters"),
        days: z.string().optional().describe("Days to look back, 1-30 (default 7)"),
      },
    },
    ({ character, days }) => {
      const n = Math.min(Math.max(Math.round(Number(days)) || 7, 1), 30);
      return user(
        [
          `Review my last ${n} days of income and my open orders ${who(character)}.`,
          `1. Call wallet with view="activity", days=${n}${characterArgs(character)}: income, expenses, net, fees and what sold. Call wallet with view="income", days=${n}${characterArgs(character)}: income per source and bounty ISK per hour. Also call wallet with view="balance"${characterArgs(character)}.`,
          `2. Call market_orders${character?.trim() ? ` with character="${character.trim()}"` : ""}: list the orders that are outbid, with my price and the best price.`,
          `3. Call contracts with state="open"${characterArgs(character)}: contracts waiting for me or for the other side, and any that expire soon.`,
          `4. Call industry with view="jobs"${characterArgs(character)}: jobs ready for delivery or finishing within a day.`,
          "Then summarise: net ISK and the three largest income and expense sources, the best-selling items, and a short to-do list (orders to update, contracts to accept or chase, jobs to deliver). Say plainly if a character could not be read.",
          CLOSING,
        ].join("\n"),
      );
    },
  );
}
