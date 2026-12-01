/**
 * Offline fixture tests for loyalty_points and standings: LP per corporation and
 * summed across characters, effective standing with Connections / Diplomacy, the
 * agent-level thresholds, missing scopes and per-character isolation.
 * Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPES } from "../config.js";
import { CONNECTIONS, DIPLOMACY, effectiveStanding, loyaltyPoints, missionLevel, standings } from "../standings.js";
import { type FakeReply, type FakeRequest, character, fakeContext, namesReply } from "./fake.js";

const ALL = [...SCOPES];
const IDA = character(5001, "Ida India", ALL);
const JON = character(5002, "Jon Juliet", ALL.filter((s) => s !== "esi-skills.read_skills.v1"));
const KAI = character(5003, "Kai Kilo", ["esi-planets.manage_planets.v1"]);
const LEO = character(5004, "Leo Lima", ALL); // ESI answers 403 for everything

const CALDARI_STATE = 500001;
const GURISTAS_PIRATES = 500010;
const CALDARI_NAVY = 1000035;
const GURISTAS = 1000127;
const SISTERS = 1000130;
const AGENT = 3008416;
const NAMES: Record<number, string> = {
  [CALDARI_STATE]: "Caldari State",
  [GURISTAS_PIRATES]: "Guristas Pirates",
  [CALDARI_NAVY]: "Caldari Navy",
  [GURISTAS]: "Guristas",
  [SISTERS]: "Sisters of EVE",
  [AGENT]: "Agent Alpha",
};

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  const m = /^\/characters\/(\d+)\/(.+)$/.exec(req.path);
  if (!m) return undefined;
  const id = Number(m[1]);
  if (id === LEO.id) return { status: 403, body: { error: "token is not valid for scope(s)" } };
  switch (m[2]) {
    case "loyalty/points":
      return id === IDA.id
        ? {
            body: [
              { corporation_id: CALDARI_NAVY, loyalty_points: 12_000 },
              { corporation_id: SISTERS, loyalty_points: 45_500 },
              { corporation_id: GURISTAS, loyalty_points: 0 },
            ],
          }
        : { body: [{ corporation_id: CALDARI_NAVY, loyalty_points: 3_000 }] };
    case "standings":
      return id === IDA.id
        ? {
            body: [
              { from_id: CALDARI_STATE, from_type: "faction", standing: 2.5 },
              { from_id: GURISTAS_PIRATES, from_type: "faction", standing: -6 },
              { from_id: CALDARI_NAVY, from_type: "npc_corp", standing: 4.6 },
              { from_id: GURISTAS, from_type: "npc_corp", standing: -3 },
              { from_id: AGENT, from_type: "agent", standing: 0.5 },
            ],
          }
        : { body: [{ from_id: CALDARI_NAVY, from_type: "npc_corp", standing: 4.6 }] };
    case "skills":
      return {
        body: {
          total_sp: 1,
          skills: [
            { skill_id: CONNECTIONS, active_skill_level: 3, trained_skill_level: 3, skillpoints_in_skill: 1 },
            { skill_id: DIPLOMACY, active_skill_level: 2, trained_skill_level: 2, skillpoints_in_skill: 1 },
          ],
        },
      };
  }
  return undefined;
}

test("effectiveStanding and missionLevel", () => {
  assert.equal(effectiveStanding(2.5, 3, 2), 3.4);
  assert.equal(effectiveStanding(-3, 3, 2), -1.96);
  assert.equal(effectiveStanding(0, 5, 5), 0);
  assert.equal(effectiveStanding(4, 0, 0), 4);
  assert.deepEqual([7, 5, 4.99, 3, 1, 0.99, -1.99, -2].map(missionLevel), [5, 4, 3, 3, 2, 1, 1, 0]);
});

test("loyalty_points: per character, zero rows dropped, summed per corporation", async () => {
  const { ctx, unmatched } = fakeContext(handler, [IDA, JON, KAI, LEO]);
  const r = await loyaltyPoints(ctx);
  assert.deepEqual(unmatched, []);
  const [ida, jon, kai, leo] = r.characters as any[];
  assert.equal(ida.total_lp, 57_500);
  assert.deepEqual(ida.corporations, [
    { corporation: "Sisters of EVE", loyalty_points: 45_500 },
    { corporation: "Caldari Navy", loyalty_points: 12_000 },
  ]);
  assert.equal(jon.total_lp, 3_000);
  assert.match(kai.error, /missing the esi-characters\.read_loyalty\.v1 scope/);
  assert.match(leo.error, /403/);
  assert.deepEqual(r.totals_by_corporation, [
    { corporation: "Sisters of EVE", loyalty_points: 45_500 },
    { corporation: "Caldari Navy", loyalty_points: 15_000 },
  ]);
});

test("standings: effective standing with social skills, agent levels, missing scopes", async () => {
  const { ctx, unmatched } = fakeContext(handler, [IDA, JON, KAI, LEO]);
  const r = await standings(ctx);
  assert.deepEqual(unmatched, []);
  const [ida, jon, kai, leo] = r.characters as any[];

  assert.equal(ida.connections_level, 3);
  assert.equal(ida.diplomacy_level, 2);
  assert.deepEqual(ida.factions, [
    { name: "Caldari State", standing: 2.5, effective: 3.4, max_agent_level: 3 },
    { name: "Guristas Pirates", standing: -6, effective: -4.72, max_agent_level: 0 },
  ]);
  assert.deepEqual(ida.corporations, [
    { name: "Caldari Navy", standing: 4.6, effective: 5.25, max_agent_level: 4 },
    { name: "Guristas", standing: -3, effective: -1.96, max_agent_level: 1 },
  ]);
  assert.deepEqual(ida.agents, [{ name: "Agent Alpha", standing: 0.5, effective: 1.64, max_agent_level: 2 }]);

  // No skills scope: raw standing used as effective, with a note.
  assert.equal(jon.connections_level, 0);
  assert.match(jon.skills_note, /esi-skills\.read_skills\.v1/);
  assert.deepEqual(jon.corporations, [{ name: "Caldari Navy", standing: 4.6, effective: 4.6, max_agent_level: 3 }]);

  assert.match(kai.error, /missing the esi-characters\.read_standings\.v1 scope/);
  assert.match(leo.error, /403/);
});
