/**
 * The MCP surface itself, offline: which tools and prompts are listed, that every tool
 * of 0.1.0 still exists as a view, and how views validate their arguments.
 *
 *   npm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { ALL_GROUPS, type RegisterOptions, legacyNames } from "../mcp/index.js";
import { mergedShape, view } from "../mcp/define.js";
import { buildServer } from "../server.js";
import { character, fakeContext } from "./fake.js";

const TOOLS = ["market", "intel", "lp_offers", "radar_check", "pi", "skills", "wallet", "market_orders", "assets", "industry", "contracts", "character", "mail"];

/** Every tool name used before 0.2.0. */
const OLD_TOOLS = [
  "jita_prices", "appraise", "market_history", "pi_colonies", "pi_expiring", "pi_storage", "pi_forecast", "character_skills",
  "skill_queue", "skill_plan", "wallet", "market_orders", "assets", "industry_jobs", "blueprints", "blueprint_cost", "buyback", "contracts",
  "wallet_activity", "jump_clones", "loyalty_points", "lp_offers", "standings", "mail", "pilot_intel", "system_threat",
  "route_threat", "radar_check", "mining_ledger", "notifications", "killmails", "wallet_income",
];

const WALLET_SCOPE = "esi-wallet.read_character_wallet.v1";

async function connect(opts: RegisterOptions = {}) {
  const fake = fakeContext(
    (req) => {
      if (req.path === "/characters/1/wallet") return { body: 1234.5 };
      if (req.path === "/universe/ids") return { body: { inventory_types: [{ id: 34, name: "Tritanium" }] } };
      if (req.path === "/markets/10000002/orders")
        return { body: [{ order_id: 1, type_id: 34, location_id: 60003760, price: 5, is_buy_order: false, volume_remain: 10 }] };
      return undefined;
    },
    [character(1, "Tester", [WALLET_SCOPE])],
  );
  const server = buildServer(fake.ctx, opts);
  const client = new Client({ name: "mcp-tools-test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0].text;
    return { isError: Boolean(res.isError), text, json: () => JSON.parse(text) };
  };
  return { client, call, fake, close: () => client.close() };
}

test("13 read-only tools are listed, each with a description for every argument", async () => {
  const { client, close } = await connect();
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), TOOLS);
    for (const t of tools) {
      assert.equal(t.annotations?.readOnlyHint, true, `${t.name} is read-only`);
      assert.equal(t.inputSchema.type, "object", `${t.name} has a flat object schema`);
      assert.ok(!("anyOf" in t.inputSchema) && !("oneOf" in t.inputSchema), `${t.name} has no top-level union`);
      for (const [arg, schema] of Object.entries(t.inputSchema.properties ?? {})) {
        assert.ok((schema as { description?: string }).description, `${t.name}.${arg} is described`);
      }
    }
    const pi = tools.find((t) => t.name === "pi")!;
    assert.deepEqual((pi.inputSchema.properties!.view as { enum: string[] }).enum, ["colonies", "expiring", "storage", "forecast"]);
    assert.deepEqual(pi.inputSchema.required, ["view"]);
    assert.match(pi.description!, /- expiring: One flat list/);
    assert.match((pi.inputSchema.properties!.within_hours as { description: string }).description, /Used by view=expiring\.$/);
    assert.equal((pi.inputSchema.properties!.character as { description: string }).description, "Character name; omit for all logged-in characters");

    const intel = tools.find((t) => t.name === "intel")!;
    assert.match((intel.inputSchema.properties!.from as { description: string }).description, /\. Required for view=route\.$/);
    assert.match((intel.inputSchema.properties!.my_group as { description: string }).description, /\. Used by view=system, route\.$/);
    const skills = tools.find((t) => t.name === "skills")!;
    assert.match((skills.inputSchema.properties!.character as { description: string }).description, /characters\. Required for view=trained\.$/);
    // wallet keeps working the way it was called before: view defaults to balance.
    assert.equal(tools.find((t) => t.name === "wallet")!.inputSchema.required, undefined);
  } finally {
    await close();
  }
});

test("every tool name used before 0.2.0 is still there as a tool or a view", () => {
  const map = legacyNames(ALL_GROUPS);
  assert.deepEqual(Object.keys(map).sort(), [...OLD_TOOLS].sort());
  assert.deepEqual(map.pi_expiring, { tool: "pi", view: "expiring" });
  assert.deepEqual(map.jita_prices, { tool: "market", view: "prices" });
  assert.deepEqual(map.route_threat, { tool: "intel", view: "route" });
  assert.deepEqual(map.wallet, { tool: "wallet", view: "balance" });
  assert.deepEqual(map.skill_plan, { tool: "skills", view: "plan" });
  assert.deepEqual(map.mining_ledger, { tool: "industry", view: "mining" });
  assert.deepEqual(map.killmails, { tool: "character", view: "killmails" });
  assert.deepEqual(map.mail, { tool: "mail" });
});

test("views run, validate their own arguments and ignore the other views'", async () => {
  const { call, close } = await connect();
  try {
    const prices = await call("market", { view: "prices", names: ["Tritanium"], percent: 85 });
    assert.ok(!prices.isError, prices.text);
    assert.equal(prices.json().prices[0].sell_min, 5);

    assert.equal((await call("wallet", {})).json().total, 1234.5);
    assert.equal((await call("wallet", { view: "balance", character: "Tester" })).json().total, 1234.5);

    const noFrom = await call("intel", { view: "route", to: "Amarr" });
    assert.ok(noFrom.isError);
    assert.equal(noFrom.text, "intel view=route needs from.");
    const noCharacter = await call("skills", { view: "trained" });
    assert.equal(noCharacter.text, "skills view=trained needs character.");
    const noPercent = await call("market", { view: "buyback", text: "Tritanium x1" });
    assert.equal(noPercent.text, "market view=buyback needs percent.");
    const tooMany = await call("market", { view: "history", names: Array.from({ length: 51 }, (_, i) => `Item ${i}`) });
    assert.match(tooMany.text, /at most 50 names/);
  } finally {
    await close();
  }
});

test("a view is required and must be a known one", async () => {
  const { client, close } = await connect();
  try {
    for (const args of [{}, { view: "nope" }]) {
      const res = await client.callTool({ name: "pi", arguments: args }).catch((err: Error) => ({ isError: true, content: [{ text: err.message }] }));
      assert.ok(res.isError);
      assert.match((res.content as { text: string }[])[0].text, /view/);
    }
  } finally {
    await close();
  }
});

test("access filter: only the no-login tools are registered", async () => {
  const { client, call, fake, close } = await connect({ access: ["public"] });
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ["market", "intel", "lp_offers"]);
    assert.ok(!(await call("market", { view: "prices", names: ["Tritanium"] })).isError);
    assert.ok(fake.calls.every((c) => c.auth === null), "no token was sent");
  } finally {
    await close();
  }
});

test("legacy option: the old tool names are listed as deprecated and still work", async () => {
  const { client, call, close } = await connect({ legacy: true });
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.deepEqual([...names].sort(), [...new Set([...TOOLS, ...OLD_TOOLS])].sort());
    assert.equal(new Set(names).size, names.length);
    const old = tools.find((t) => t.name === "jita_prices")!;
    assert.match(old.description!, /^Deprecated, removed in the next release: use market with view="prices"\./);
    assert.equal(old.inputSchema.properties!.view, undefined);
    assert.equal((await call("jita_prices", { names: ["Tritanium"] })).json().prices[0].sell_min, 5);
  } finally {
    await close();
  }
});

test("two views cannot declare the same argument differently", () => {
  const run = async () => null;
  const group = {
    name: "x",
    title: "x",
    intro: "x",
    views: {
      a: view({ access: "public", title: "a", description: "a", args: { n: z.number().describe("n") }, run }),
      b: view({ access: "public", title: "b", description: "b", args: { n: z.number().describe("n") }, run }),
    },
  };
  assert.throws(() => mergedShape(group, Object.entries(group.views)), /declare "n" differently/);
});

test("prompts: three routines that name the tools and views to call", async () => {
  const { client, close } = await connect();
  try {
    const { prompts } = await client.listPrompts();
    assert.deepEqual(prompts.map((p) => p.name), ["pi_round", "undock_brief", "weekly_review"]);
    const text = async (name: string, args: Record<string, string>) => {
      const res = await client.getPrompt({ name, arguments: args });
      assert.equal(res.messages.length, 1);
      assert.equal(res.messages[0].role, "user");
      return (res.messages[0].content as { text: string }).text;
    };
    const pi = await text("pi_round", { character: "Tester" });
    assert.match(pi, /view="expiring", within_hours=24, character="Tester"/);
    assert.match(pi, /view="forecast"/);
    assert.match(await text("pi_round", {}), /for all my logged-in characters/);

    const brief = await text("undock_brief", { from: "Jita", to: "Amarr", my_group: "Kazma Kurek Holding" });
    assert.match(brief, /radar_check/);
    assert.match(brief, /view="route", from="Jita", to="Amarr", my_group="Kazma Kurek Holding"/);

    const week = await text("weekly_review", {});
    assert.match(week, /last 7 days/);
    assert.match(week, /view="activity", days=7/);
    assert.match(await text("weekly_review", { days: "99" }), /last 30 days/);

    // Every tool and view a prompt names exists.
    const views = new Map(ALL_GROUPS.map((g) => [g.name, g.flat ? [] : Object.keys(g.views)]));
    for (const body of [pi, brief, week]) {
      for (const [, tool, v] of body.matchAll(/Call (\w+) with view="(\w+)"/g)) {
        assert.ok(views.get(tool)?.includes(v), `${tool} view=${v} exists`);
      }
    }
  } finally {
    await close();
  }
});
