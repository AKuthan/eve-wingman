import { z } from "zod";
import { skillQueue } from "../../character.js";
import { characterSkills } from "../../tools.js";
import { type ToolGroup, characterArg, view } from "../define.js";

export const skills: ToolGroup = {
  name: "skills",
  title: "Skills and skill queue",
  intro: "Skills of the logged-in characters: what is trained and what is in the training queue.",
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
  },
};
