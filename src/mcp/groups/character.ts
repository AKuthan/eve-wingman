import { z } from "zod";
import { jumpClones } from "../../activity.js";
import { DEFAULT_KILLMAILS, DEFAULT_KILLMAIL_DAYS, KILLMAIL_KINDS, MAX_KILLMAILS, MAX_KILLMAIL_DAYS, killmails } from "../../killmails.js";
import { CATEGORIES, DEFAULT_NOTIFICATIONS, DEFAULT_NOTIFICATION_DAYS, MAX_NOTIFICATIONS, MAX_NOTIFICATION_DAYS, notifications } from "../../notifications.js";
import { loyaltyPoints, standings } from "../../standings.js";
import { type ToolGroup, characterArg, view } from "../define.js";

// Shared by the notifications and killmails views, whose ranges differ.
const days = z
  .number()
  .int()
  .optional()
  .describe(
    `How many days back: notifications 1-${MAX_NOTIFICATION_DAYS} (default ${DEFAULT_NOTIFICATION_DAYS}), killmails 1-${MAX_KILLMAIL_DAYS} (default ${DEFAULT_KILLMAIL_DAYS}); clamped`,
  );
const limit = z
  .number()
  .int()
  .optional()
  .describe(`Rows per character: notifications 1-${MAX_NOTIFICATIONS} (default ${DEFAULT_NOTIFICATIONS}), killmails 1-${MAX_KILLMAILS} (default ${DEFAULT_KILLMAILS}); clamped`);

export const character: ToolGroup = {
  name: "character",
  title: "Character: clones, standings, loyalty points, notifications, kills and losses",
  intro: "State of the logged-in characters themselves: jump clones and implants, NPC standings, loyalty points held, in-game notifications, and their own kills and losses.",
  views: {
    clones: view({
      access: "character",
      legacyName: "jump_clones",
      title: "Jump clones and implants",
      description:
        "Per character: home station, jump clones (location and implants), implants of the active clone, when the last clone jump happened and when the next one is possible (cooldown reduced by Infomorph Synchronizing).",
      args: { character: characterArg },
      run: (ctx, a) => jumpClones(ctx, a.character),
    }),
    standings: view({
      access: "character",
      legacyName: "standings",
      title: "NPC standings",
      description:
        "NPC standings per character toward factions, corporations and agents: raw standing, effective standing after Connections / Diplomacy, and the highest security-mission agent level that standing unlocks (L2 1.0, L3 3.0, L4 5.0, L5 7.0).",
      args: { character: characterArg },
      run: (ctx, a) => standings(ctx, a.character),
    }),
    loyalty_points: view({
      access: "character",
      legacyName: "loyalty_points",
      title: "Loyalty points",
      description:
        "Loyalty points (LP) per character and NPC corporation, largest first, plus the per-corporation sum across characters (LP itself stays with each character). For what the LP is worth, use lp_offers.",
      args: { character: characterArg },
      run: (ctx, a) => loyaltyPoints(ctx, a.character),
    }),
    notifications: view({
      access: "character",
      legacyName: "notifications",
      title: "In-game notifications",
      description:
        "In-game notifications of the logged-in characters, read-only (nothing is marked as read). attention lists what needs a look first, newest first and once per event: structures, starbases and customs offices under attack, reinforced or destroyed, fuel alerts, war declarations, corporation applications and membership or CEO changes, sovereignty and moon extraction events; level critical marks attacks and wars. The rest is listed per character. Each row has a readable title, the time and the parsed details (system, structure, who, timers). Needs the esi-characters.read_notifications.v1 scope: a character that logged in before it was added gets an error asking to log in again.",
      args: {
        character: characterArg,
        days,
        category: z.enum(CATEGORIES).optional().describe("Only this category"),
        attention_only: z.boolean().optional().describe("Leave out the informational notifications (default false)"),
        limit,
      },
      run: (ctx, a) => notifications(ctx, { character: a.character, days: a.days, category: a.category, attentionOnly: a.attention_only, limit: a.limit }),
    }),
    killmails: view({
      access: "character",
      legacyName: "killmails",
      title: "Own kills and losses",
      description:
        "The logged-in characters' own recent kills and losses, newest first: ship, system and security, time, number of attackers and a zKillboard link. A loss also lists who got the final blow, the fitted modules by slot, drones, implants and cargo, and an estimated value at current Jita 4-4 prices. Needs the esi-killmails.read_killmails.v1 scope: a character that logged in before it was added gets an error asking to log in again.",
      args: {
        character: characterArg,
        kind: z.enum(KILLMAIL_KINDS).optional().describe("all (default), losses or kills"),
        days,
        limit,
      },
      run: (ctx, a) => killmails(ctx, { character: a.character, kind: a.kind, days: a.days, limit: a.limit }),
    }),
  },
};
