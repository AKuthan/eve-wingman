import { z } from "zod";
import { skillQueue } from "../../character.js";
import { skillPlan } from "../../skillPlan.js";
import { characterSkills } from "../../tools.js";
import { type ToolGroup, characterArg, view } from "../define.js";

export const skills: ToolGroup = {
  name: "skills",
  title: "Skills, skill queue and skill plan",
  intro: "Skills of the logged-in characters: what is trained, what is in the training queue, and what is still missing for a ship, item or skill level.",
  views: {
    trained: view({
      access: "character",
      legacyName: "character_skills",
      title: "Character skills",
      description: "Trained skills (name and level) for one logged-in character, optionally filtered by a substring of the skill name.",
      args: {
        character: characterArg,
        filter: z.string().optional().describe('Case-insensitive substring of the skill name, e.g. "Planet"'),
      },
      required: ["character"],
      run: (ctx, a) => characterSkills(ctx, a.character!, a.filter),
    }),
    queue: view({
      access: "character",
      legacyName: "skill_queue",
      title: "Skill queue",
      description:
        "Skill training queue per character: skill in training with target level and finish time, when the whole queue finishes, number of queued skills, and paused / empty flags.",
      args: { character: characterArg },
      run: (ctx, a) => skillQueue(ctx, a.character),
    }),
    plan: view({
      access: "character",
      legacyName: "skill_plan",
      title: "Skill plan",
      description:
        "What a character still has to train to use a ship or item, or to reach a level of a skill: the missing skill levels in a valid training order (prerequisites first), skill points and estimated training time left for each and in total. Levels already trained or in the skill queue are recognised. can_use_now lists the characters that can already use the target. Names must be exact EVE names (case-insensitive).",
      args: {
        character: characterArg,
        target: z.string().min(1).max(100).describe('Exact name of a ship, item or skill, e.g. "Sabre" or "Caldari Cruiser"'),
        level: z.number().int().min(1).max(5).optional().describe("Level to plan for; required when target is a skill, not allowed otherwise"),
      },
      run: (ctx, a) => skillPlan(ctx, a.target, a.level, a.character),
    }),
  },
};
