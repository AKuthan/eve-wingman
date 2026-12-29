/**
 * Offline fixture tests for skill_plan: skill point maths, prerequisite ordering, the
 * missing-levels calculation, the skill queue, and the tool end to end on a fake ESI.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { type Requirement, type SkillInfo, applyQueue, formatDuration, missingSteps, requiredLevels, skillPlan, spForLevel } from "../skillPlan.js";
import { type FakeReply, type FakeRequest, character, fakeContext, isoIn } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

test("spForLevel: skill points per level and rank", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((l) => spForLevel(1, l)), [0, 250, 1415, 8000, 45255, 256000]);
  assert.equal(spForLevel(5, 5), 1_280_000);
  assert.equal(spForLevel(8, 1), 2000);
});

test("formatDuration", () => {
  assert.equal(formatDuration(59 * 60), "59m");
  assert.equal(formatDuration(3 * 3600 + 5 * 60), "3h 5m");
  assert.equal(formatDuration(2 * 86400 + 60), "2d 0h 1m");
});

test("requiredLevels: prerequisites first, highest level wins, a cycle does not hang", () => {
  // 1 needs 2 III and 3 I; 2 needs 3 IV; 4 needs 1 I and 3 II; 9 and 10 need each other.
  const reqs: Record<number, Requirement[]> = {
    1: [{ skillId: 2, level: 3 }, { skillId: 3, level: 1 }],
    2: [{ skillId: 3, level: 4 }],
    4: [{ skillId: 1, level: 1 }, { skillId: 3, level: 2 }],
    9: [{ skillId: 10, level: 1 }],
    10: [{ skillId: 9, level: 2 }],
  };
  const pre = (id: number) => reqs[id] ?? [];
  const order = requiredLevels([{ skillId: 4, level: 5 }, { skillId: 1, level: 2 }], pre);
  assert.deepEqual(order, [
    { skillId: 3, level: 4 },
    { skillId: 2, level: 3 },
    { skillId: 1, level: 2 },
    { skillId: 4, level: 5 },
  ]);
  const pos = new Map(order.map((r, i) => [r.skillId, i]));
  for (const r of order) for (const p of pre(r.skillId)) assert.ok(pos.get(p.skillId)! < pos.get(r.skillId)!, `${p.skillId} before ${r.skillId}`);

  const cyc = requiredLevels([{ skillId: 9, level: 1 }], pre);
  assert.deepEqual(cyc.map((r) => r.skillId).sort(), [10, 9].sort());
});

test("missingSteps: trained levels skipped, partial points subtracted, queue flagged, time from attributes", () => {
  const info: Record<number, SkillInfo> = {
    1: { rank: 1, primary: "perception", secondary: "willpower" },
    2: { rank: 2, primary: "intelligence", secondary: "memory" },
    3: { rank: 1, primary: "perception", secondary: "willpower" },
  };
  const needed = [{ skillId: 1, level: 3 }, { skillId: 2, level: 2 }, { skillId: 3, level: 4 }];
  const trained = new Map([
    [1, { level: 1, sp: 1000 }], // 750 points into level 2
    [3, { level: 4, sp: 45255 }],
  ]);
  const finish = isoIn(5);
  const queued = new Map([[1, new Map<number, string | null>([[2, finish]])]]);
  const attrs = { charisma: 19, intelligence: 20, memory: 20, perception: 27, willpower: 21 };

  const steps = missingSteps(needed, (id) => info[id], trained, queued, attrs);
  assert.deepEqual(
    steps.map((s) => [s.skillId, s.level, s.sp_left, s.in_queue]),
    [
      [1, 2, 415, true],
      [1, 3, 6585, false],
      [2, 1, 500, false],
      [2, 2, 2329, false],
    ],
  );
  assert.equal(steps[0].queue_finish_date, finish);
  // perception 27 + willpower 21 / 2 = 37.5 SP per minute
  assert.equal(steps[1].training_seconds, Math.round((6585 / 37.5) * 60));
  // intelligence 20 + memory 20 / 2 = 30 SP per minute
  assert.equal(steps[2].training_seconds, 1000);

  const noAttrs = missingSteps(needed, (id) => info[id], trained);
  assert.ok(noAttrs.every((s) => s.training_seconds === null && !s.in_queue));
  // Points beyond the level (stale data) never give a negative step.
  assert.equal(missingSteps([{ skillId: 1, level: 1 }], (id) => info[id], new Map([[1, { level: 0, sp: 9999 }]]))[0].sp_left, 0);
});

test("applyQueue: finished entries count as trained, the rest are queued", () => {
  const { trained, queued } = applyQueue(
    new Map([[1, { level: 1, sp: 250 }]]),
    [
      { skill_id: 1, queue_position: 0, finished_level: 2, finish_date: isoIn(-2), level_end_sp: 1415 },
      { skill_id: 1, queue_position: 1, finished_level: 3, finish_date: isoIn(3) },
      { skill_id: 2, queue_position: 2, finished_level: 1 },
    ],
    Date.now(),
  );
  assert.deepEqual(trained.get(1), { level: 2, sp: 1415 });
  assert.deepEqual([...queued.get(1)!.keys()], [3]);
  assert.equal(queued.get(2)!.get(1), null);
});

// ---- tool level --------------------------------------------------------------------

const ALL = [...SCOPES];
const ANA = character(3001, "Ana Alpha", ALL); // can fly the ship
const BEN = character(3002, "Ben Bravo", ALL); // part way, one level in the queue
const CEM = character(3003, "Cem Charlie", ALL.filter((s) => s !== "esi-skills.read_skillqueue.v1")); // attributes fail
const DOT = character(3004, "Dot Delta", ["esi-planets.manage_planets.v1"]);

const SHIP = 900;
const FRIGATE = 901; // rank 2, needs Command I
const COMMAND = 902; // rank 1
const DESTROYER = 903; // rank 2, needs Frigate III
const dogma = (pairs: [number, number][]) => pairs.map(([attribute_id, value]) => ({ attribute_id, value }));
const TYPES: Record<number, { name: string; dogma_attributes: { attribute_id: number; value: number }[] }> = {
  [SHIP]: { name: "Test Destroyer", dogma_attributes: dogma([[182, DESTROYER], [277, 1], [183, FRIGATE], [278, 2]]) },
  [FRIGATE]: { name: "Test Frigate Skill", dogma_attributes: dogma([[275, 2], [180, 167], [181, 168], [182, COMMAND], [277, 1]]) },
  [COMMAND]: { name: "Test Command", dogma_attributes: dogma([[275, 1], [180, 167], [181, 168]]) },
  [DESTROYER]: { name: "Test Destroyer Skill", dogma_attributes: dogma([[275, 2], [180, 167], [181, 168], [182, FRIGATE], [277, 3]]) },
};
const skill = (skill_id: number, level: number, sp: number) => ({ skill_id, trained_skill_level: level, active_skill_level: level, skillpoints_in_skill: sp });
const SKILLS: Record<number, ReturnType<typeof skill>[]> = {
  [ANA.id]: [skill(COMMAND, 5, 256000), skill(FRIGATE, 3, 16000), skill(DESTROYER, 1, 500)],
  [BEN.id]: [skill(COMMAND, 1, 250), skill(FRIGATE, 2, 2830)],
  [CEM.id]: [{ ...skill(COMMAND, 3, 8000), active_skill_level: 2 }],
};
const BEN_FINISH = isoIn(10);

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.method === "POST" && req.path === "/universe/ids") {
    const hits = Object.entries(TYPES)
      .filter(([, t]) => (req.body as string[]).some((n) => n.toLowerCase() === t.name.toLowerCase()))
      .map(([id, t]) => ({ id: Number(id), name: t.name }));
    return { body: hits.length ? { inventory_types: hits } : {} };
  }
  const type = /^\/universe\/types\/(\d+)\/?$/.exec(req.path);
  if (type) return TYPES[Number(type[1])] ? { body: TYPES[Number(type[1])] } : undefined;
  const ch = /^\/characters\/(\d+)\/(skills|attributes|skillqueue)\/?$/.exec(req.path);
  if (!ch) return undefined;
  const id = Number(ch[1]);
  if (ch[2] === "skills") return { body: { skills: SKILLS[id] ?? [], total_sp: 0 } };
  if (ch[2] === "attributes") {
    if (id === CEM.id) return { status: 403 };
    return { body: { charisma: 19, intelligence: 20, memory: 20, perception: 27, willpower: 21 } };
  }
  return { body: id === BEN.id ? [{ skill_id: FRIGATE, queue_position: 0, finished_level: 3, finish_date: BEN_FINISH }] : [] };
}

test("skill_plan: ship target across characters", async () => {
  const { ctx, calls, unmatched } = fakeContext(handler, [ANA, BEN, CEM, DOT]);
  const r = await skillPlan(ctx, "test destroyer");
  assert.deepEqual(unmatched, []);
  assert.deepEqual(r.target, { name: "Test Destroyer", type_id: SHIP, kind: "item" });
  assert.deepEqual(r.requirements, [
    { skill: "Test Destroyer Skill", level: 1 },
    { skill: "Test Frigate Skill", level: 2 },
  ]);
  assert.deepEqual(r.all_required_skills, [
    { skill: "Test Command", level: 1 },
    { skill: "Test Frigate Skill", level: 3 },
    { skill: "Test Destroyer Skill", level: 1 },
  ]);
  assert.deepEqual(r.can_use_now, ["Ana Alpha"]);
  const [ana, ben, cem, dot] = r.characters as any[];

  assert.equal(ana.can_use, true);
  assert.deepEqual(ana.steps, []);
  assert.equal(ana.total.sp, 0);

  assert.equal(ben.can_use, false);
  assert.deepEqual(
    ben.steps.map((s: any) => [s.skill, s.level, s.sp_left, s.in_queue]),
    [
      ["Test Frigate Skill", 3, 16000 - 2830, true],
      ["Test Destroyer Skill", 1, 500, false],
    ],
  );
  assert.equal(ben.steps[0].queue_finish_date, BEN_FINISH);
  assert.ok(ben.steps[0].queue_finish_date_local);
  assert.equal(ben.total.sp, 13170 + 500);
  assert.equal(ben.not_in_queue.sp, 500);
  assert.equal(ben.not_in_queue.training_seconds, 800); // 500 SP at 37.5 per minute
  assert.equal(ben.not_in_queue.training_time, "13m");
  assert.equal(ben.total.training_seconds, Math.round((13170 / 37.5) * 60) + 800);
  assert.equal(ben.attributes.perception, 27);

  // Attributes fail and no queue scope: skill points only, with the reasons.
  assert.equal(cem.can_use, false);
  assert.equal(cem.missing_levels, 4);
  assert.equal(cem.total.sp, 16000 + 500);
  assert.equal(cem.total.training_seconds, null);
  assert.equal(cem.total.training_time, null);
  assert.ok(cem.steps.every((s: any) => s.training_time === null));
  assert.match(cem.note, /Attributes could not be read/);
  assert.match(cem.note, /esi-skills\.read_skillqueue\.v1/);
  assert.match(cem.note, /Alpha state/);
  assert.ok(!calls.some((c) => c.path === `/characters/${CEM.id}/skillqueue`));

  assert.match(dot.error, /missing the esi-skills\.read_skills\.v1 scope/);
  assert.ok(!calls.some((c) => c.path.startsWith(`/characters/${DOT.id}/`)));
  // Read-only: nothing but GETs and the name lookup.
  assert.ok(calls.every((c) => c.method === "GET" || c.path === "/universe/ids"));
});

test("skill_plan: skill target with a level, one character", async () => {
  const { ctx, calls } = fakeContext(handler, [ANA, BEN]);
  const r = await skillPlan(ctx, "Test Destroyer Skill", 2, "ben");
  assert.deepEqual(r.target, { name: "Test Destroyer Skill", type_id: DESTROYER, kind: "skill", level: 2 });
  assert.deepEqual(r.requirements, [{ skill: "Test Frigate Skill", level: 3 }]);
  const [ben] = r.characters as any[];
  assert.equal(r.characters.length, 1);
  assert.deepEqual(
    ben.steps.map((s: any) => `${s.skill} ${s.level}`),
    ["Test Frigate Skill 3", "Test Destroyer Skill 1", "Test Destroyer Skill 2"],
  );
  assert.equal(ben.steps[2].sp_left, 2829 - 500);

  // Type data is fetched once per type however often it is asked for.
  await skillPlan(ctx, "Test Destroyer");
  const typeCalls = calls.filter((c) => c.path.startsWith("/universe/types/")).map((c) => c.path);
  assert.equal(new Set(typeCalls).size, typeCalls.length);
});

test("skill_plan: unknown name and wrong use of level", async () => {
  const { ctx } = fakeContext(handler, [ANA]);
  await assert.rejects(skillPlan(ctx, "No Such Thing"), /Unknown item or skill/);
  await assert.rejects(skillPlan(ctx, "Test Command"), /is a skill: pass level/);
  await assert.rejects(skillPlan(ctx, "Test Destroyer", 3), /is not a skill/);
});
