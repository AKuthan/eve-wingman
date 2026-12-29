/**
 * Every MCP tool, in the order clients list them. Tools whose views are all "public"
 * come first: `registerGroups(..., { access: ["public"] })` serves exactly those, which
 * is what a hosted, no-login variant would expose.
 */
import type { ToolGroup } from "./define.js";
import { character } from "./groups/character.js";
import { industry } from "./groups/industry.js";
import { intel } from "./groups/intel.js";
import { market } from "./groups/market.js";
import { pi } from "./groups/pi.js";
import { skills } from "./groups/skills.js";
import { assets, contracts, lpOffers, mail, marketOrders, radarCheck } from "./groups/standalone.js";
import { wallet } from "./groups/wallet.js";

export const ALL_GROUPS: readonly ToolGroup[] = [
  // no login
  market,
  intel,
  lpOffers,
  // this PC's chat logs
  radarCheck,
  // logged-in characters
  pi,
  skills,
  wallet,
  marketOrders,
  assets,
  industry,
  contracts,
  character,
  mail,
];

export { legacyNames, registerGroups, type Access, type RegisterOptions, type ToolGroup, type View } from "./define.js";
export { registerPrompts, PROMPT_NAMES } from "./prompts.js";
