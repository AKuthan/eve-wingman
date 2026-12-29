import { jumpClones } from "../../activity.js";
import { loyaltyPoints, standings } from "../../standings.js";
import { type ToolGroup, characterArg, view } from "../define.js";

export const character: ToolGroup = {
  name: "character",
  title: "Character: clones, standings and loyalty points",
  intro: "State of the logged-in characters themselves: jump clones and implants, NPC standings, and loyalty points held.",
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
  },
};
