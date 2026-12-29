/**
 * Smoke tests against the LIVE ESI API (Tranquility).
 * Authenticated tests are skipped when no character has run `eve-wingman login`.
 *
 *   npm test
 */
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getAccessToken } from "../auth.js";
import { loadConfig } from "../config.js";
import { EsiClient } from "../esi.js";
import { NameResolver } from "../names.js";
import { BLUEPRINT_ROW_LIMIT, BLUEPRINT_SCOPE, blueprints } from "../blueprints.js";
import { SCOPE, assets, industryJobs, marketOrders, skillQueue, wallet } from "../character.js";
import { CLONE_SCOPE, jumpClones, walletActivity } from "../activity.js";
import { KILLMAILS_SCOPE, killmails } from "../killmails.js";
import { NOTIFICATIONS_SCOPE, notifications } from "../notifications.js";
import { walletIncome } from "../income.js";
import { HUB_NAMES, HUBS, appraise } from "../appraise.js";
import { CONTRACT_SCOPE, buyback, contracts } from "../buyback.js";
import { lpOffers } from "../lp.js";
import { marketHistory } from "../market.js";
import { piColonies, piExpiring, piForecast, piStorage } from "../pi.js";
import { type Context, JITA_44_STATION_ID, characterSkills, jitaPrices } from "../tools.js";
import { pilotIntel, routeThreat, systemThreat } from "../intel.js";
import { RefClient } from "../ref.js";
import { MINING_SCOPE, miningLedger } from "../mining.js";
import { ZkbClient } from "../zkb.js";

const esi = new EsiClient();
const ctx: Context = {
  esi,
  names: new NameResolver(esi, null), // don't touch the on-disk cache from tests
  zkb: new ZkbClient(),
  ref: new RefClient(),
  characters: async () => (await loadConfig()).characters,
  token: (id) => getAccessToken(id),
};
/** The 32 tools before 0.2.0 are views of these 13 (see src/mcp); setup is the first-run guide. */
const ALL_TOOLS = ["market", "intel", "lp_offers", "radar_check", "pi", "skills", "wallet", "market_orders", "assets", "industry", "contracts", "character", "mail", "setup"];
const characters = (await loadConfig()).characters;
const noChars = characters.length === 0 ? "no characters logged in (run `eve-wingman login`)" : false;
/** A `_local` twin must be null exactly when the UTC field is, and denote the same instant. */
const sameInstant = (utc: string | null | undefined, local: string | null | undefined, what: string) => {
  if (!utc) return assert.equal(local, null, what);
  assert.match(local!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/, what);
  assert.equal(Date.parse(local!), Date.parse(utc), what);
};
const okResult = <T extends { character: string }>(rows: T[]) => {
  for (const r of rows) assert.ok(!("error" in r), `${r.character}: ${(r as { error?: string }).error}`);
  return rows as Exclude<T, { error: string }>[];
};

test("Jita 4-4 station id resolves to the right station", async () => {
  const { data } = await esi.request<{ name: string; system_id: number }>(`/universe/stations/${JITA_44_STATION_ID}`);
  assert.match(data.name, /^Jita IV - Moon 4 - Caldari Navy Assembly Plant/);
});

test("jita_prices returns sell/buy for known items and reports unknown ones", async () => {
  const r = await jitaPrices(ctx, ["Tritanium", "mexallon", "PLEX", "Definitely Not An Item 123"]);
  assert.deepEqual(r.unresolved, ["Definitely Not An Item 123"]);
  const trit = r.prices.find((p) => p.type_id === 34);
  assert.ok(trit, "Tritanium present");
  assert.equal(trit.name, "Tritanium");
  assert.ok(trit.sell_min! > 0 && trit.buy_max! > 0, "has both sides");
  assert.ok(trit.sell_min! >= trit.buy_max!, "spread is non-negative");
  const mex = r.prices.find((p) => p.name === "Mexallon");
  assert.ok(mex && mex.sell_min! > 0, "lower-case name resolved and priced");
  // PLEX trades on the global PLEX market, not in station: priced there, with a note.
  const plex = r.prices.find((p) => p.name === "PLEX");
  assert.ok(plex && plex.sell_min! > 0 && plex.buy_max! > 0 && /global PLEX market/.test(plex.note!));
  console.log("  Tritanium:", trit.sell_min, "/", trit.buy_max, " Mexallon:", mex.sell_min, "/", mex.buy_max);
});

test("market_history of PLEX uses the global PLEX market", async () => {
  const [plex] = (await marketHistory(ctx, ["PLEX"], 30)).items;
  assert.ok("average_price" in plex, JSON.stringify(plex));
  assert.equal(plex.region_id, 19000001);
  assert.ok(plex.average_price > 0 && plex.avg_daily_volume > 0);
});

test("appraise prices a list at every hub, with the compressed form", async () => {
  const r = await appraise({ ...ctx, characters: async () => [] }, "Tritanium\t1.000\nFullerite-C32 x10\nnot an item", [...HUB_NAMES]);
  assert.deepEqual(r.unresolved, ["not an item"]);
  assert.equal(r.failed, undefined, JSON.stringify(r.failed));
  assert.equal(r.totals.length, HUB_NAMES.length);
  const trit = r.items.find((i) => i.item === "Tritanium")!;
  assert.equal(trit.quantity, 1000);
  assert.ok(trit.prices[0].sell_total! >= trit.prices[0].instant_total! && trit.prices[0].instant_total! > 0);
  assert.ok(!("if_compressed" in trit));
  const gas = r.items.find((i) => i.item === "Fullerite-C32")!;
  const c = (gas as { if_compressed?: { item: string; volume_m3: number; sell_total: number | null } }).if_compressed!;
  assert.equal(c.item, "Compressed Fullerite-C32");
  assert.ok(c.volume_m3 < gas.volume_m3 && c.sell_total! > 0);
});

test("buyback pays a percent of the Jita buy price", async () => {
  const r = await buyback(ctx, "Tritanium\t1.000\nnot an item", 85);
  assert.deepEqual(r.unresolved, ["not an item"]);
  const [trit] = r.items;
  assert.ok(trit.jita_buy! > 0 && Math.abs(trit.payout! - trit.jita_buy_total! * 0.85) < 0.01);
  assert.equal(r.contract_price, Math.round(r.jita_buy_total * 0.85));
});

test("contracts answers for every character (data or a missing-scope error)", async () => {
  const chars = await ctx.characters();
  if (!chars.length) return;
  const r = await contracts(ctx, { percent: 85 });
  assert.equal(r.characters.length, chars.length);
  for (const [i, c] of chars.entries()) {
    const row = r.characters[i] as { error?: string; contracts?: unknown[] };
    if (c.scopes.includes(CONTRACT_SCOPE)) assert.ok(Array.isArray(row.contracts), row.error);
    else assert.match(row.error ?? "", /esi-contracts/);
  }
});

test("hub stations have the expected names", async () => {
  for (const h of Object.values(HUBS)) {
    const { data } = await esi.request<{ name: string }>(`/universe/stations/${h.station}`);
    assert.ok(data.name.startsWith(h.name), data.name);
  }
});

test("lp_offers values a public LP store without a login", async () => {
  // Small store (hundreds of requests otherwise); no characters, so no LP and untrained fees.
  const r = await lpOffers({ ...ctx, characters: async () => [] }, { corporation: "Wiyrkomi Corporation", limit: 3 });
  const c = r.corporations[0];
  assert.ok("skipped" in c, JSON.stringify(c));
  assert.ok(c.total_offers > 0 && c.offers.length > 0);
  for (const o of c.offers) assert.ok(o.unit_price > 0 && o.lp_cost > 0 && o.unit_price <= o.average_price_30d, o.item);
  assert.ok(c.offers.every((o, i) => i === 0 || c.offers[i - 1].isk_per_lp >= o.isk_per_lp), "best first");
  console.log(`  Wiyrkomi: ${c.offers[0].item} ${c.offers[0].isk_per_lp} ISK/LP of ${c.total_offers} offers`);
});

test("repeated calls are served from cache (no extra network)", async () => {
  await jitaPrices(ctx, ["Tritanium"]);
  const before = esi.stats.network;
  await jitaPrices(ctx, ["Tritanium"]);
  assert.equal(esi.stats.network, before, "second call must not hit the network");
  const names = await ctx.names.names([34]);
  assert.equal(names.get(34), "Tritanium");
  assert.equal(esi.stats.network, before, "type name comes from cache");
});

test("market_history summarises 30 days of Tritanium and reports unknown names", async () => {
  const r = await marketHistory(ctx, ["Tritanium", "Definitely Not An Item 123"], 30);
  assert.deepEqual(r.unresolved, ["Definitely Not An Item 123"]);
  assert.equal(r.region_id, 10000002);
  assert.match(r.data_scope, /not just Jita/);
  assert.equal(r.items.length, 1);
  const trit = r.items[0];
  assert.equal(trit.name, "Tritanium");
  assert.ok("average_price" in trit, JSON.stringify(trit));
  assert.ok(trit.days_with_data > 0 && trit.days_with_data <= 30);
  assert.ok(trit.avg_daily_volume > 0 && trit.average_price > 0 && trit.last_average > 0);
  assert.ok(trit.lowest <= trit.average_price && trit.average_price <= trit.highest);
  assert.ok(!("daily" in trit), "daily rows are off by default");
  console.log(`  Tritanium 30d: avg ${trit.average_price}, ${trit.avg_daily_volume} units/day, ${trit.change_pct}% over ${trit.days_with_data} days`);

  const before = esi.stats.network;
  const again = await marketHistory(ctx, ["Tritanium"], 30, true);
  assert.equal(esi.stats.network, before, "second call must not hit the network");
  const daily = again.items[0];
  assert.ok("daily" in daily && daily.daily!.length === trit.days_with_data);
});

test("pi_colonies lists colonies for every logged-in character", { skip: noChars }, async () => {
  const r = await piColonies(ctx);
  assert.equal(r.characters.length, characters.length);
  for (const c of r.characters) {
    assert.ok(!("error" in c), `${c.character}: ${"error" in c ? c.error : ""}`);
    for (const col of c.colonies!) {
      assert.ok(col.system && col.planet && col.planet_type);
      for (const e of col.extractors) {
        assert.ok(e.product === null || typeof e.product === "string");
        sameInstant(e.expiry_time, e.expiry_time_local, "extractor expiry");
      }
      sameInstant(col.last_update, col.last_update_local, "colony last_update");
    }
    console.log(`  ${c.character}: ${c.colonies!.length} colonies`);
  }
});

test("pi_forecast estimates every colony of every logged-in character", { skip: noChars }, async () => {
  const r = await piForecast(ctx);
  assert.equal(r.errors, undefined, JSON.stringify(r.errors));
  for (const c of r.colonies) {
    assert.ok(Date.parse(c.as_of!) <= Date.now() && !c.warning, c.planet);
    sameInstant(c.as_of, c.as_of_local, c.planet);
    sameInstant(c.first_full_at, c.first_full_at_local, c.planet);
    for (const s of c.structures) assert.ok(s.fill_percent_now! >= 0 && s.fill_percent_now! <= 100.1, `${c.planet} ${s.structure} ${s.fill_percent_now}`);
  }
});

test("pi_expiring returns a sorted list for every logged-in character", { skip: noChars }, async () => {
  const r = await piExpiring(ctx, 24 * 7);
  assert.ok(!r.errors, JSON.stringify(r.errors));
  const times = r.extractors.map((e) => Date.parse(e.expiry_time));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  assert.ok(r.extractors.every((e) => e.hours_left <= 24 * 7 && (!e.expired || e.hours_left <= 0)));
  assert.ok(r.timezone);
  for (const e of r.extractors) sameInstant(e.expiry_time, e.expiry_time_local, "pi_expiring expiry");
  console.log(`  ${r.count} extractors within 7 days, ${r.idle_colonies.length} idle colonies`);
});

test("pi_storage returns fill levels for every logged-in character, fullest first", { skip: noChars }, async () => {
  const r = await piStorage(ctx);
  assert.ok(!r.errors, JSON.stringify(r.errors));
  assert.equal(r.count, r.structures.length);
  for (const s of r.structures) {
    assert.ok(s.character && s.planet && s.structure && s.contents.length);
    assert.ok(s.capacity_m3! > 0 && s.used_m3 > 0, `${s.structure}: ${s.used_m3} / ${s.capacity_m3}`);
    assert.ok(s.fill_percent! >= 0 && s.fill_percent! <= 100.1, `${s.structure}: ${s.fill_percent}%`);
    sameInstant(s.last_update, s.last_update_local, "pi_storage last_update");
  }
  const fills = r.structures.map((s) => s.fill_percent!);
  assert.deepEqual(fills, [...fills].sort((a, b) => b - a));
  console.log(`  ${r.count} non-empty structures, fullest ${fills[0] ?? "-"}%`);
});

const SKILLS_SCOPE = "esi-skills.read_skills.v1" as const;
type CharacterRecord = (typeof characters)[number];
/**
 * Runs `fn` as one subtest per logged-in character, sequentially (protects the
 * ESI error limit). Characters without `scope` are skipped with the reason; a
 * failing character does not stop the others.
 */
const forEachCharacter =
  (scope: string, fn: (c: CharacterRecord) => Promise<void>) =>
  async (t: import("node:test").TestContext) => {
    for (const c of characters) {
      await t.test(c.name, async (st) => {
        if (!c.scopes.includes(scope)) return st.skip(`missing scope ${scope} (run \`eve-wingman login\` again)`);
        await fn(c);
      });
    }
  };

test(
  "character_skills returns named skills and filters",
  { skip: noChars },
  forEachCharacter(SKILLS_SCOPE, async ({ name }) => {
    const all = await characterSkills(ctx, name);
    assert.equal(all.character, name);
    assert.ok(all.total_sp > 0 && all.count > 0);
    assert.ok(all.skills.every((s) => !s.name.startsWith("#") && s.level >= 0 && s.level <= 5));
    const filtered = await characterSkills(ctx, name, "planet");
    assert.ok(filtered.skills.every((s) => s.name.toLowerCase().includes("planet")));
    console.log(`  ${name}: ${all.count} skills, ${filtered.count} matching "planet"`);
  }),
);

test(
  "skill_queue returns queue state",
  { skip: noChars },
  forEachCharacter(SCOPE.skillqueue, async ({ name }) => {
    const [c] = okResult((await skillQueue(ctx, name)).characters) as any[];
    assert.equal(c.character, name);
    assert.equal(typeof c.paused, "boolean");
    assert.equal(c.empty, c.queue_length === 0);
    if (c.current) {
      assert.ok(!c.current.skill.startsWith("#"));
      sameInstant(c.current.finish_date, c.current.finish_date_local, "skill finish");
    }
    sameInstant(c.queue_finish_date, c.queue_finish_date_local, "queue finish");
    console.log(`  ${name}: ${c.queue_length} queued, paused=${c.paused}`);
  }),
);

test(
  "wallet returns a numeric balance",
  { skip: noChars },
  forEachCharacter(SCOPE.wallet, async ({ name }) => {
    const r = await wallet(ctx, name);
    const [c] = okResult(r.characters) as any[];
    assert.equal(c.character, name);
    assert.equal(typeof c.balance, "number");
    assert.equal(r.total, Math.round(c.balance * 100) / 100);
  }),
);

test(
  "market_orders lists open orders with names",
  { skip: noChars },
  forEachCharacter(SCOPE.orders, async ({ name }) => {
    const [c] = okResult((await marketOrders(ctx, name)).characters) as any[];
    assert.equal(c.character, name);
    for (const o of c.orders) {
      assert.ok(!o.item.startsWith("#") && o.location && (o.side === "buy" || o.side === "sell"));
      if (o.location.startsWith("Jita IV - Moon 4")) assert.ok("outbid" in o);
      sameInstant(o.expires, o.expires_local, "order expires");
      sameInstant(o.issued, o.issued_local, "order issued");
    }
    console.log(`  ${name}: ${c.count} open orders`);
  }),
);

test(
  "assets summary and search stay within the row limit",
  { skip: noChars },
  forEachCharacter(SCOPE.assets, async ({ name }) => {
    const summary = await assets(ctx, name);
    assert.deepEqual(okResult(summary.characters).map((c) => c.character), [name]);
    assert.ok(summary.rows_shown <= 200);
    const found = await assets(ctx, name, "a");
    okResult(found.characters);
    assert.ok(found.rows_shown <= 200);
    console.log(`  ${name}: ${summary.total_rows} locations, ${found.total_rows} rows matching "a"`);
  }),
);

test(
  "industry_jobs lists active jobs",
  { skip: noChars },
  forEachCharacter(SCOPE.industry, async ({ name }) => {
    const [c] = okResult((await industryJobs(ctx, name)).characters) as any[];
    assert.equal(c.character, name);
    for (const j of c.jobs) {
      assert.ok(j.activity && j.product && typeof j.ready === "boolean");
      sameInstant(j.end_date, j.end_date_local, "job end");
    }
    console.log(`  ${name}: ${c.count} jobs, ${c.ready_count} ready`);
  }),
);

test(
  "blueprints lists originals and copies",
  { skip: noChars },
  forEachCharacter(BLUEPRINT_SCOPE, async ({ name }) => {
    const r = await blueprints(ctx, name);
    const [c] = okResult(r.characters) as any[];
    assert.equal(c.character, name);
    assert.ok(r.rows_shown <= BLUEPRINT_ROW_LIMIT);
    for (const b of c.blueprints) {
      assert.ok(b.blueprint && !b.blueprint.startsWith("#") && b.count > 0 && b.location);
      assert.equal(b.kind === "copy", typeof b.runs === "number");
    }
    console.log(`  ${name}: ${c.originals} originals, ${c.copies} copies in ${c.rows} rows`);
  }),
);

test(
  "wallet_activity summarises journal and transactions",
  { skip: noChars },
  forEachCharacter(SCOPE.wallet, async ({ name }) => {
    const r = await walletActivity(ctx, name);
    const [c] = okResult(r.characters) as any[];
    assert.equal(c.character, name);
    assert.equal(c.net, Math.round((c.income + c.expenses) * 100) / 100);
    for (const x of [...c.sold, ...c.bought]) assert.ok(!x.item.startsWith("#") && x.quantity > 0);
    sameInstant(c.last_transaction_date, c.last_transaction_date_local, "last transaction");
    sameInstant(r.since, r.since_local, "since");
    console.log(`  ${name}: net ${c.net} ISK, ${c.transactions} transactions in ${r.days} days`);
  }),
);

test(
  "mining_ledger lists the ledger with names and consistent totals",
  { skip: noChars },
  forEachCharacter(MINING_SCOPE, async ({ name }) => {
    const r = await miningLedger(ctx, { character: name, withValue: true });
    const [c] = okResult(r.characters) as any[];
    assert.equal(c.character, name);
    sameInstant(r.as_of, r.as_of_local, "as_of");
    for (const e of c.entries) assert.ok(/^\d{4}-\d\d-\d\d$/.test(e.date) && !e.ore.startsWith("#") && !e.system.startsWith("#") && e.quantity > 0);
    assert.equal(c.by_ore.reduce((s: number, o: any) => s + o.quantity, 0), c.total_quantity);
    assert.equal(c.by_day.reduce((s: number, d: any) => s + d.quantity, 0), c.total_quantity);
    console.log(`  ${name}: ${c.total_quantity} units over ${c.days_mined} days, ${c.sell_value} ISK at Jita sell`);
  }),
);

test(
  "wallet_income groups the journal and agrees with wallet_activity",
  { skip: noChars },
  forEachCharacter(SCOPE.wallet, async ({ name }) => {
    const [r, a] = await Promise.all([walletIncome(ctx, name), walletActivity(ctx, name)]);
    const [c] = okResult(r.characters) as any[];
    const [ac] = okResult(a.characters) as any[];
    assert.equal(c.character, name);
    // The two calls take "now" a moment apart, so an entry right at the window edge may differ.
    assert.ok(Math.abs(c.net - ac.net) < 1 || r.since !== a.since, "same net as wallet_activity");
    const groupNet = c.groups.filter((g: any) => g.group !== "own_transfers").reduce((s: number, g: any) => s + g.net, 0);
    assert.ok(Math.abs(groupNet - c.net) < 1, "groups add up to net");
    for (const s of c.bounties.session_list) sameInstant(s.start, s.start_local, "session start");
    console.log(`  ${name}: net ${c.net} ISK, ${c.bounties.ticks} bounty ticks, ${c.bounties.isk_per_hour ?? "-"} ISK/h`);
  }),
);

test(
  "mining_ledger without the scope asks for a new login instead of failing",
  { skip: noChars },
  async () => {
    const r = await miningLedger(ctx);
    // Read again: a login while the tests run changes the scopes the tool sees.
    const now = (await loadConfig()).characters;
    for (const c of r.characters as any[]) {
      const has = now.find((x) => x.name === c.character)!.scopes.includes(MINING_SCOPE);
      if (!has) assert.match(c.error, /missing the .*mining.* scope.*eve-wingman login/s, c.character);
    }
    if (now.some((x) => !x.scopes.includes(MINING_SCOPE))) assert.match(r.login_note!, /developer page/);
  },
);

test(
  "jump_clones lists clones and the next jump",
  { skip: noChars },
  forEachCharacter(CLONE_SCOPE.clones, async ({ name }) => {
    const [c] = okResult((await jumpClones(ctx, name)).characters) as any[];
    assert.equal(c.character, name);
    assert.equal(typeof c.jump_available, "boolean");
    sameInstant(c.next_jump_date, c.next_jump_date_local, "next jump");
    for (const j of c.jump_clones) assert.ok(j.location && Array.isArray(j.implants));
    console.log(`  ${name}: ${c.jump_clone_count} jump clones, available=${c.jump_available}`);
  }),
);

test(
  "notifications lists the recent in-game notifications",
  { skip: noChars },
  forEachCharacter(NOTIFICATIONS_SCOPE, async ({ name }) => {
    const r = await notifications(ctx, { character: name, days: 30 });
    const [c] = okResult(r.characters) as any[];
    assert.equal(c.character, name);
    for (const n of [...r.attention, ...c.notifications]) {
      assert.ok(n.title && n.category && n.level);
      sameInstant(n.timestamp, n.timestamp_local, "notification time");
    }
    console.log(`  ${name}: ${c.count} notifications, ${c.attention_count} need attention`);
  }),
);

test(
  "killmails lists the character's own kills and losses",
  { skip: noChars },
  forEachCharacter(KILLMAILS_SCOPE, async ({ name }) => {
    const [c] = okResult((await killmails(ctx, { character: name, limit: 3 })).characters) as any[];
    assert.equal(c.character, name);
    for (const k of c.killmails) {
      assert.ok(k.ship && k.system);
      sameInstant(k.time, k.time_local, "killmail time");
    }
    console.log(`  ${name}: ${c.kills} kills, ${c.losses} losses`);
  }),
);

test("system_threat: Jita is high-sec in The Forge and has gates and kills", async () => {
  const r = await systemThreat(ctx, "jita", ["Amarr"]);
  assert.equal(r.system, "Jita");
  assert.equal(r.band, "high");
  assert.equal(r.region, "The Forge");
  assert.ok(r.gates.length > 1 && !r.dead_end);
  assert.ok(r.kills.fetched > 0, "zKillboard returned kills for Jita");
  sameInstant(r.kills.newest, r.kills.newest_local, "newest kill");
  const [route] = r.routes as { to: string; jumps: number }[];
  assert.equal(route.to, "Amarr");
  assert.ok(route.jumps > 5);
  console.log(`  Jita: ${r.kills.player_kills_7d} player kills in 7 d, ${route.jumps} jumps to Amarr`);
});

test("route_threat: Jita to Amarr, shortest goes through low-sec and secure does not", async () => {
  const r = await routeThreat(ctx, "jita", "amarr", { hours: 6 });
  assert.equal(r.from, "Jita");
  assert.equal(r.to, "Amarr");
  assert.equal(r.systems.length, r.jumps + 1);
  assert.equal(r.systems[0].system, "Jita");
  assert.equal(r.systems[r.jumps].system, "Amarr");
  assert.equal(r.summary.systems_not_checked, 0);
  const secure = r.other_routes.find((o) => o.prefer === "secure")!;
  assert.ok(secure.jumps !== null && secure.jumps >= r.jumps);
  for (const s of r.systems) if (s.kills && s.kills.player_kills > 0) sameInstant(s.kills.newest, s.kills.newest_local, s.system);
  console.log(`  Jita -> Amarr: ${r.jumps} jumps (secure ${secure.jumps}), ${r.summary.player_kills} player kills in 6 h, hot: ${r.summary.hot_systems.map((h) => h.system).join(", ")}`);

  const avoided = await routeThreat(ctx, "Jita", "Perimeter", { avoid: ["New Caldari"], hours: 1 });
  assert.equal(avoided.jumps, 1);
  assert.deepEqual(avoided.avoided, ["New Caldari"]);
});

test("pilot_intel: CCP's own corporation resolves and has a profile", async () => {
  const r = await pilotIntel(ctx, "c c p", "corporation");
  assert.equal(r.kind, "corporation");
  assert.equal(r.name, "C C P");
  assert.equal((r.profile as { ticker?: string }).ticker, "-CCP-");
  assert.equal(typeof r.kills.count, "number");
  console.log(`  C C P: ${r.kills.count} recent kills, ${r.losses.count} recent losses`);
});

test("MCP server over stdio exposes all tools and prompts and answers market view=prices", async () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const client = new Client({ name: "smoke-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli], stderr: "ignore" }));
  try {
    assert.match(client.getInstructions() ?? "", /_local/, "server instructions mention local times");
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...ALL_TOOLS].sort());
    const { prompts } = await client.listPrompts();
    assert.deepEqual(prompts.map((p) => p.name).sort(), ["pi_round", "undock_brief", "weekly_review"]);
    const res = await client.callTool({ name: "market", arguments: { view: "prices", names: ["Pyerite"] } });
    assert.ok(!res.isError);
    const body = JSON.parse((res.content as { text: string }[])[0].text);
    assert.equal(body.prices[0].name, "Pyerite");
    assert.ok(body.prices[0].sell_min > 0);
  } finally {
    await client.close();
  }
});
