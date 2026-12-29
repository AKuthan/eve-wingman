import { SCOPE } from "./character.js";
import type { EsiClient } from "./esi.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, authOpts, perCharacter, requireScope } from "./tools.js";

/**
 * skill_plan: what a character still has to train to use an item or reach a skill level.
 *
 *   GET /universe/types/{id}            public; required skills, skill rank and attributes (dogma)
 *   GET /characters/{id}/skills         esi-skills.read_skills.v1
 *   GET /characters/{id}/attributes     esi-skills.read_skills.v1
 *   GET /characters/{id}/skillqueue     esi-skills.read_skillqueue.v1 (optional)
 *
 * Requirements are read live from ESI, one request per skill in the tree, and kept in memory
 * for the life of the process: they are static between game patches and ESI caches them too.
 */

const SKILLS_SCOPE = "esi-skills.read_skills.v1";

/** Dogma attribute pairs: required skill N → its level. */
const REQUIREMENT_ATTRIBUTES: readonly (readonly [number, number])[] = [
  [182, 277],
  [183, 278],
  [184, 279],
  [1285, 1286],
  [1289, 1287],
  [1290, 1288],
];
const ATTR_RANK = 275; // skillTimeConstant
const ATTR_PRIMARY = 180;
const ATTR_SECONDARY = 181;

export const CHARACTER_ATTRIBUTES = ["charisma", "intelligence", "memory", "perception", "willpower"] as const;
export type CharacterAttribute = (typeof CHARACTER_ATTRIBUTES)[number];
export type Attributes = Record<CharacterAttribute, number>;

/** Dogma attribute id → character attribute, as used by a skill's primary / secondary attribute. */
const ATTRIBUTE_BY_ID: Record<number, CharacterAttribute> = {
  164: "charisma",
  165: "intelligence",
  166: "memory",
  167: "perception",
  168: "willpower",
};

export interface Requirement {
  skillId: number;
  level: number;
}

export interface SkillInfo {
  rank: number;
  primary?: CharacterAttribute;
  secondary?: CharacterAttribute;
}

export interface TypeData {
  id: number;
  name: string;
  requires: Requirement[];
  /** Present when the type is a skill. */
  skill?: SkillInfo;
}

// ---- pure core ---------------------------------------------------------------------

/** Total skill points needed to have a skill of `rank` at `level` (0 for level 0). */
export function spForLevel(rank: number, level: number): number {
  if (level <= 0) return 0;
  return Math.ceil(250 * rank * 2 ** (2.5 * (level - 1)));
}

/**
 * Every skill needed for `roots`, prerequisites included, with the highest level asked for
 * anywhere in the tree. The order is a valid training order: a skill comes after all of its
 * prerequisites.
 */
export function requiredLevels(roots: readonly Requirement[], prerequisites: (skillId: number) => readonly Requirement[]): Requirement[] {
  const need = new Map<number, number>();
  const seen = new Set<number>();
  const order: number[] = [];
  const visit = (r: Requirement) => {
    need.set(r.skillId, Math.max(need.get(r.skillId) ?? 0, r.level));
    if (seen.has(r.skillId)) return; // already placed, or a cycle in the data
    seen.add(r.skillId);
    for (const p of prerequisites(r.skillId)) visit(p);
    order.push(r.skillId);
  };
  for (const r of roots) visit(r);
  return order.map((skillId) => ({ skillId, level: need.get(skillId)! }));
}

export interface TrainedSkill {
  level: number;
  sp: number;
}

export interface QueueEntry {
  skill_id: number;
  queue_position: number;
  finished_level: number;
  finish_date?: string;
  level_end_sp?: number;
}

/**
 * Splits a skill queue at `now`: entries that have already finished count as trained (ESI
 * moves them to the skill list only on the next login), the rest are levels still in the queue.
 */
export function applyQueue(trained: ReadonlyMap<number, TrainedSkill>, queue: readonly QueueEntry[], now: number) {
  const out = new Map(trained);
  /** skill id → level → finish date (null when the queue is paused). */
  const queued = new Map<number, Map<number, string | null>>();
  for (const e of [...queue].sort((a, b) => a.queue_position - b.queue_position)) {
    if (e.finish_date && Date.parse(e.finish_date) <= now) {
      const cur = out.get(e.skill_id) ?? { level: 0, sp: 0 };
      if (e.finished_level > cur.level) out.set(e.skill_id, { level: e.finished_level, sp: Math.max(cur.sp, e.level_end_sp ?? 0) });
      continue;
    }
    const levels = queued.get(e.skill_id) ?? new Map<number, string | null>();
    levels.set(e.finished_level, e.finish_date ?? null);
    queued.set(e.skill_id, levels);
  }
  return { trained: out, queued };
}

export interface Step {
  skillId: number;
  level: number;
  rank: number;
  sp_left: number;
  /** null when the character's attributes are unknown. */
  training_seconds: number | null;
  in_queue: boolean;
  queue_finish_date: string | null;
}

/**
 * One step per level that is not trained yet, in the order of `needed`. Skill points already
 * put into the next level are taken off its step.
 */
export function missingSteps(
  needed: readonly Requirement[],
  skills: (skillId: number) => SkillInfo | undefined,
  trained: ReadonlyMap<number, TrainedSkill>,
  queued: ReadonlyMap<number, ReadonlyMap<number, string | null>> = new Map(),
  attributes: Attributes | null = null,
): Step[] {
  const steps: Step[] = [];
  for (const { skillId, level: target } of needed) {
    const info = skills(skillId);
    const rank = info?.rank ?? 1;
    const have = trained.get(skillId) ?? { level: 0, sp: 0 };
    const perMinute = attributes && info?.primary && info.secondary ? attributes[info.primary] + attributes[info.secondary] / 2 : 0;
    for (let level = have.level + 1; level <= target; level++) {
      const floor = spForLevel(rank, level - 1);
      const top = spForLevel(rank, level);
      const start = level === have.level + 1 ? Math.min(Math.max(have.sp, floor), top) : floor;
      const spLeft = top - start;
      const finish = queued.get(skillId)?.get(level);
      steps.push({
        skillId,
        level,
        rank,
        sp_left: spLeft,
        training_seconds: perMinute > 0 ? Math.round((spLeft / perMinute) * 60) : null,
        in_queue: finish !== undefined,
        queue_finish_date: finish ?? null,
      });
    }
  }
  return steps;
}

/** "2d 4h 10m"; leading zero units are dropped. */
export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

// ---- ESI ---------------------------------------------------------------------------

interface TypeResponse {
  name: string;
  dogma_attributes?: { attribute_id: number; value: number }[];
}

const typeCache = new WeakMap<EsiClient, Map<number, Promise<TypeData>>>();

/** Required skills of a type, and rank / attributes when it is a skill. Cached per ESI client. */
export function typeData(ctx: Context, typeId: number): Promise<TypeData> {
  let cache = typeCache.get(ctx.esi);
  if (!cache) typeCache.set(ctx.esi, (cache = new Map()));
  let p = cache.get(typeId);
  if (!p) {
    p = ctx.esi.request<TypeResponse>(`/universe/types/${typeId}`).then(({ data }) => {
      const attr = new Map((data.dogma_attributes ?? []).map((a) => [a.attribute_id, a.value]));
      const requires: Requirement[] = [];
      for (const [skillAttr, levelAttr] of REQUIREMENT_ATTRIBUTES) {
        const skillId = attr.get(skillAttr);
        const level = attr.get(levelAttr);
        if (skillId && level && skillId !== typeId) requires.push({ skillId: Math.round(skillId), level: Math.round(level) });
      }
      const rank = attr.get(ATTR_RANK);
      return {
        id: typeId,
        name: data.name,
        requires,
        ...(rank !== undefined && {
          skill: { rank, primary: ATTRIBUTE_BY_ID[attr.get(ATTR_PRIMARY) ?? 0], secondary: ATTRIBUTE_BY_ID[attr.get(ATTR_SECONDARY) ?? 0] },
        }),
      };
    });
    cache.set(typeId, p);
    const c = cache;
    p.catch(() => c.delete(typeId)); // a failure is not cached
  }
  return p;
}

/** Loads every skill reachable from `roots` (breadth first, a level of the tree at a time). */
async function loadTree(ctx: Context, roots: readonly Requirement[]): Promise<Map<number, TypeData>> {
  const loaded = new Map<number, TypeData>();
  let frontier = [...new Set(roots.map((r) => r.skillId))];
  while (frontier.length) {
    const batch = await Promise.all(frontier.map((id) => typeData(ctx, id)));
    for (const t of batch) loaded.set(t.id, t);
    frontier = [...new Set(batch.flatMap((t) => t.requires.map((r) => r.skillId)))].filter((id) => !loaded.has(id));
  }
  return loaded;
}

interface SkillsResponse {
  skills: { skill_id: number; trained_skill_level: number; active_skill_level: number; skillpoints_in_skill: number }[];
}

const sumSteps = (steps: Step[], timed: boolean) => {
  const seconds = timed ? steps.reduce((a, s) => a + (s.training_seconds ?? 0), 0) : null;
  return {
    sp: steps.reduce((a, s) => a + s.sp_left, 0),
    training_seconds: seconds,
    training_time: seconds === null ? null : formatDuration(seconds),
  };
};

export async function skillPlan(ctx: Context, target: string, level?: number, character?: string) {
  const resolved = (await ctx.names.typeIds([target])).get(target.trim());
  if (!resolved) throw new Error(`Unknown item or skill "${target}". Use the exact EVE name, e.g. "Sabre" or "Caldari Cruiser".`);
  const root = await typeData(ctx, resolved.id);
  const isSkill = root.skill !== undefined;
  if (isSkill && level === undefined) throw new Error(`${root.name} is a skill: pass level (1-5) to say which level to plan for.`);
  if (!isSkill && level !== undefined) throw new Error(`${root.name} is not a skill: leave level out.`);

  const roots: Requirement[] = isSkill ? [{ skillId: root.id, level: level! }] : root.requires;
  const tree = await loadTree(ctx, roots);
  const needed = requiredLevels(roots, (id) => tree.get(id)?.requires ?? []);
  const nameOf = (id: number) => tree.get(id)?.name ?? `#${id}`;
  const now = Date.now();

  const characters = await perCharacter(ctx, character, async (c) => {
    requireScope(c, SKILLS_SCOPE);
    const hasQueueScope = c.scopes.includes(SCOPE.skillqueue);
    const notes: string[] = [];
    const [skills, attributes, queue] = await Promise.all([
      ctx.esi.request<SkillsResponse>(`/characters/${c.id}/skills`, authOpts(ctx, c)).then((r) => r.data),
      ctx.esi
        .request<Attributes>(`/characters/${c.id}/attributes`, authOpts(ctx, c))
        .then((r) => r.data)
        .catch((err: unknown) => {
          notes.push(`Attributes could not be read (${(err as Error).message}): skill points only, no training time.`);
          return null;
        }),
      hasQueueScope
        ? ctx.esi
            .request<QueueEntry[]>(`/characters/${c.id}/skillqueue`, authOpts(ctx, c))
            .then((r) => r.data)
            .catch((err: unknown) => {
              notes.push(`Skill queue could not be read (${(err as Error).message}): queued levels are not recognised.`);
              return [] as QueueEntry[];
            })
        : [],
    ]);
    if (!hasQueueScope) notes.push(`No ${SCOPE.skillqueue} scope: levels already in the skill queue are not recognised.`);
    if (skills.skills.some((s) => s.active_skill_level < s.trained_skill_level)) {
      notes.push("This character is in Alpha state: training times assume Omega speed (Alpha trains at half speed and cannot train every skill).");
    }

    const state = applyQueue(new Map(skills.skills.map((s) => [s.skill_id, { level: s.trained_skill_level, sp: s.skillpoints_in_skill }])), queue, now);
    const steps = missingSteps(needed, (id) => tree.get(id)?.skill, state.trained, state.queued, attributes);
    const timed = attributes !== null && steps.every((s) => s.training_seconds !== null);
    return {
      can_use: steps.length === 0,
      missing_levels: steps.length,
      steps: steps.map((s) => ({
        skill: nameOf(s.skillId),
        level: s.level,
        rank: s.rank,
        sp_left: s.sp_left,
        training_seconds: s.training_seconds,
        training_time: s.training_seconds === null ? null : formatDuration(s.training_seconds),
        in_queue: s.in_queue,
        ...(s.in_queue && { queue_finish_date: s.queue_finish_date, queue_finish_date_local: toLocal(s.queue_finish_date ?? undefined) }),
      })),
      total: sumSteps(steps, timed),
      not_in_queue: sumSteps(
        steps.filter((s) => !s.in_queue),
        timed,
      ),
      ...(attributes && { attributes: Object.fromEntries(CHARACTER_ATTRIBUTES.map((a) => [a, attributes[a]])) }),
      ...(notes.length && { note: notes.join(" ") }),
    };
  });

  return {
    timezone: localTimeZone(),
    target: { name: root.name, type_id: root.id, kind: isSkill ? ("skill" as const) : ("item" as const), ...(isSkill && { level }) },
    requirements: root.requires.map((r) => ({ skill: nameOf(r.skillId), level: r.level })),
    all_required_skills: needed.map((r) => ({ skill: nameOf(r.skillId), level: r.level })),
    can_use_now: characters.filter((c) => "can_use" in c && c.can_use).map((c) => c.character),
    characters,
    note: "steps are in a valid training order (prerequisites first). sp_left counts skill points already put into a level. training_time uses the character's current attributes (primary + secondary / 2 skill points per minute) with no boosters; for a level that is in the skill queue, queue_finish_date is when it actually finishes. Skills the queue finished in the past count as trained.",
  };
}
