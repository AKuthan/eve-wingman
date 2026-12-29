import { z } from "zod";
import { DEFAULT_COST_ROWS, MAX_COST_ROWS, blueprintCost } from "../../blueprintCost.js";
import { BLUEPRINT_KINDS, BLUEPRINT_ROW_LIMIT, blueprints } from "../../blueprints.js";
import { industryJobs } from "../../character.js";
import { MAX_MINING_DAYS, MINING_ROW_LIMIT, miningLedger } from "../../mining.js";
import { type ToolGroup, characterArg, view } from "../define.js";

const search = z.string().min(1).max(100).optional().describe('Case-insensitive substring of the blueprint name, e.g. "Analyzer"');

export const industry: ToolGroup = {
  name: "industry",
  title: "Industry jobs, blueprints, build profit and mining ledger",
  intro: "Industry of the logged-in characters: running jobs, the blueprints they own, what building from those blueprints costs and returns, and what they mined.",
  views: {
    jobs: view({
      access: "character",
      legacyName: "industry_jobs",
      title: "Industry jobs",
      description:
        "Active industry jobs per character: activity, product, runs, end time, hours left, status and location. Jobs that are finished and waiting for delivery are flagged ready.",
      args: { character: characterArg },
      run: (ctx, a) => industryJobs(ctx, a.character),
    }),
    blueprints: view({
      access: "character",
      legacyName: "blueprints",
      title: "Blueprints",
      description: `Blueprints per character: original (BPO) or copy (BPC), runs left on copies, material and time efficiency (ME / TE), count and the station / structure they are in (containers and ships resolved like assets). Optional name search and kind filter. At most ${BLUEPRINT_ROW_LIMIT} rows; truncated is set when cut.`,
      args: {
        character: characterArg,
        search,
        kind: z.enum(BLUEPRINT_KINDS).optional().describe("Only originals (BPO) or only copies (BPC)"),
      },
      run: (ctx, a) => blueprints(ctx, a.character, a.search, a.kind),
    }),
    blueprint_cost: view({
      access: "character",
      legacyName: "blueprint_cost",
      title: "Blueprint build cost and profit",
      description: `What building from the blueprints you own costs and returns, most profitable first: materials (EVE Ref data, the blueprint's own ME) bought at Jita 4-4 sell, the product sold at Jita 4-4 after fees, profit per run and for every run on the copies, margin and build time. With system, adds an estimated job cost from that system's manufacturing cost index. Structure and rig bonuses and the facility tax are not included. Without search this prices every blueprint and can take about a minute on the first call. Up to ${MAX_COST_ROWS} rows.`,
      args: {
        character: characterArg,
        search,
        system: z.string().min(1).max(100).optional().describe('Exact solar system the job runs in, for the job cost estimate, e.g. "Uadelah"'),
        basis: z.enum(["sell", "buy"]).optional().describe("Product price: sell = listed at the lowest sell price (default), buy = sold at once into the highest buy order"),
        limit: z.number().int().optional().describe(`Rows to return, clamped to 1-${MAX_COST_ROWS} (default ${DEFAULT_COST_ROWS})`),
        with_materials: z.boolean().optional().describe("List each row's materials with quantity and cost (default: only when 3 rows or fewer are returned)"),
      },
      run: (ctx, a) =>
        blueprintCost(ctx, { character: a.character, search: a.search, system: a.system, basis: a.basis, limit: a.limit, withMaterials: a.with_materials }),
    }),
    mining: view({
      access: "character",
      legacyName: "mining_ledger",
      title: "Mining ledger",
      description: `What each character mined over the last N days (max ${MAX_MINING_DAYS}, all ESI keeps): date, solar system, ore and quantity, with totals per character, per ore, per day and per system, and totals across characters. With with_value, the ore is priced as mined at Jita 4-4 (lowest sell and highest buy, today's prices). Dates are EVE days (UTC). At most ${MINING_ROW_LIMIT} detail rows, newest first; the totals always cover everything. A character that logged in before this view existed gets an error asking to log in again; the others are still returned.`,
      args: {
        character: characterArg,
        days: z.number().int().optional().describe(`Window in days, clamped to 1-${MAX_MINING_DAYS} (default ${MAX_MINING_DAYS})`),
        with_value: z.boolean().optional().describe("Add Jita 4-4 sell / buy values (default false)"),
      },
      run: (ctx, a) => miningLedger(ctx, { character: a.character, days: a.days, withValue: a.with_value }),
    }),
  },
};
