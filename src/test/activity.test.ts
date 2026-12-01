/**
 * Offline fixture tests for wallet_activity and jump_clones: journal / transaction
 * aggregation, the day window, clone-jump cooldown with Infomorph Synchronizing,
 * missing scopes and per-character isolation. Fake ESI, no login, no keychain.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { INFOMORPH_SYNCHRONIZING, jumpClones, walletActivity } from "../activity.js";
import { SCOPES } from "../config.js";
import { toLocal } from "../time.js";
import { type FakeReply, type FakeRequest, character, fakeContext, isoIn, namesReply } from "./fake.js";

delete process.env.EVE_WINGMAN_TIMEZONE;

const ALL = [...SCOPES];
const IDA = character(4001, "Ida India", ALL);
const JON = character(4002, "Jon Juliet", ALL.filter((s) => s !== "esi-clones.read_implants.v1" && s !== "esi-skills.read_skills.v1"));
const KAI = character(4003, "Kai Kilo", ["esi-planets.manage_planets.v1"]);
const LEO = character(4004, "Leo Lima", ALL); // ESI answers 500-free 403 for everything

const JITA = 60003760;
const AMARR = 60008494;
const NAMES: Record<number, string> = {
  34: "Tritanium",
  2393: "Bacteria",
  9832: "Coolant",
  22107: "High-grade Snake Alpha",
  10228: "Zainou 'Gnome' Shield Management SM-705",
  [JITA]: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
  [AMARR]: "Amarr VIII (Oris) - Emperor Family Academy",
};

const J = (id: number, hoursAgo: number, ref_type: string, amount: number) => ({
  id,
  date: isoIn(-hoursAgo),
  ref_type,
  amount,
  description: ref_type,
});
const TX = (id: number, hoursAgo: number, type_id: number, quantity: number, unit_price: number, is_buy: boolean) => ({
  transaction_id: id,
  date: isoIn(-hoursAgo),
  type_id,
  location_id: JITA,
  quantity,
  unit_price,
  is_buy,
  is_personal: true,
  client_id: 1,
  journal_ref_id: id,
});

const JOURNAL_P1 = [J(1, 1, "market_transaction", 1_000_000), J(2, 1, "transaction_tax", -36_000), J(3, 2, "brokers_fee", -15_000)];
const JOURNAL_P2 = [
  { ...J(4, 30, "player_donation", 500_000), first_party_id: 9_000_001, second_party_id: 4001 }, // from a stranger
  { ...J(7, 30, "player_donation", 300_000), first_party_id: 4002, second_party_id: 4001 }, // from Jon (own character)
  J(5, 24 * 10, "market_escrow", -200_000),
  J(6, 24 * 40, "bounty_prizes", 9e9),
];
const IDA_TX = [
  TX(1, 1, 9832, 100, 10_000, false), // sold 1,000,000
  TX(2, 3, 2393, 1000, 500, false), // sold 500,000
  TX(3, 5, 9832, 50, 12_000, false), // sold 600,000 -> Coolant 150 @ 10,666.67
  TX(4, 24 * 10, 34, 20_000, 10, true), // bought 200,000
  TX(5, 24 * 40, 34, 1, 1e9, false), // outside 30 days
];
const JON_TX = [TX(10, 2, 2393, 2000, 400, false)]; // sold 800,000

const LAST_JUMP = isoIn(-10);
const lastJumpMs = Date.parse(LAST_JUMP);

function handler(req: FakeRequest): FakeReply | undefined {
  if (req.path === "/universe/names" && req.method === "POST") return namesReply(NAMES, req);
  const m = /^\/characters\/(\d+)\/(.+)$/.exec(req.path);
  if (!m) return undefined;
  const id = Number(m[1]);
  if (id === LEO.id) return { status: 403, body: { error: "token is not valid for scope(s)" } };
  switch (m[2]) {
    case "wallet/journal": {
      if (id === JON.id) return { body: [J(20, 2, "market_transaction", 800_000)] };
      const page = req.query.get("page");
      return { body: page === "2" ? JOURNAL_P2 : JOURNAL_P1, headers: { "x-pages": "2", "last-modified": "Mon, 23 Nov 2026 10:00:00 GMT" } };
    }
    case "wallet/transactions":
      return { body: id === IDA.id ? IDA_TX : JON_TX };
    case "clones":
      return id === IDA.id
        ? {
            body: {
              home_location: { location_id: AMARR, location_type: "station" },
              last_clone_jump_date: LAST_JUMP,
              jump_clones: [
                { jump_clone_id: 1, location_id: JITA, location_type: "station", implants: [22107], name: "Trade" },
                { jump_clone_id: 2, location_id: AMARR, location_type: "station", implants: [] },
              ],
            },
          }
        : { body: { last_clone_jump_date: isoIn(-30), jump_clones: [] } };
    case "implants":
      return { body: [10228] };
    case "skills":
      return { body: { total_sp: 1, skills: [{ skill_id: INFOMORPH_SYNCHRONIZING, active_skill_level: 4, trained_skill_level: 4, skillpoints_in_skill: 1 }] } };
  }
  return undefined;
}

test("wallet_activity: journal and transactions within the window, per character and in total", async () => {
  const { ctx, unmatched } = fakeContext(handler, [IDA, JON, KAI, LEO]);
  const r = await walletActivity(ctx);
  assert.deepEqual(unmatched, []);
  assert.equal(r.days, 30);
  assert.equal(r.since_local, toLocal(r.since));

  const [ida, jon, kai, leo] = r.characters as any[];
  assert.equal(ida.income, 1_500_000);
  assert.equal(ida.expenses, -251_000);
  assert.equal(ida.net, 1_249_000);
  assert.equal(ida.transfers_between_own_characters, 300_000, "own-character donation kept out of income");
  assert.deepEqual(ida.by_type.find((t: any) => t.ref_type === "player_donation"), { ref_type: "player_donation", amount: 800_000, count: 2 });
  assert.equal(ida.fees_and_taxes, -51_000);
  assert.deepEqual(ida.by_type[0], { ref_type: "market_transaction", amount: 1_000_000, count: 1 });
  assert.ok(!ida.by_type.some((t: any) => t.ref_type === "bounty_prizes"), "40-day-old entry excluded");
  assert.equal(ida.sales_isk, 2_100_000);
  assert.equal(ida.purchases_isk, 200_000);
  assert.equal(ida.transactions, 4);
  assert.deepEqual(ida.sold[0], { item: "Coolant", quantity: 150, isk: 1_600_000, avg_price: 10666.67 });
  assert.deepEqual(ida.bought, [{ item: "Tritanium", quantity: 20_000, isk: 200_000, avg_price: 10 }]);
  assert.equal(ida.last_transaction_date_local, toLocal(ida.last_transaction_date));

  assert.equal(jon.sales_isk, 800_000);
  assert.match(kai.error, /missing the esi-wallet\.read_character_wallet\.v1 scope/);
  assert.match(leo.error, /403/);

  assert.equal(r.totals.net, 2_049_000);
  assert.equal(r.totals.sales_isk, 2_900_000);
  // Bacteria: Ida 500,000 + Jon 800,000 = 1,300,000, ranked after Coolant.
  assert.deepEqual(r.top_sold.map((x) => [x.item, x.isk]), [
    ["Coolant", 1_600_000],
    ["Bacteria", 1_300_000],
  ]);
});

test("wallet_activity: days is clamped and narrows the window", async () => {
  const { ctx } = fakeContext(handler, [IDA]);
  const r = await walletActivity(ctx, "ida", 1);
  const ida = r.characters[0] as any;
  assert.equal(r.days, 1);
  assert.equal(ida.income, 1_000_000);
  assert.equal(ida.purchases_isk, 0);
  assert.equal((await walletActivity(ctx, "ida", 999)).days, 30);
});

test("jump_clones: cooldown with Infomorph Synchronizing, names, implants, missing scopes", async () => {
  const { ctx, unmatched } = fakeContext(handler, [IDA, JON, KAI, LEO]);
  const r = await jumpClones(ctx);
  assert.deepEqual(unmatched, []);
  const [ida, jon, kai, leo] = r.characters as any[];

  // 24 h - 4 levels = 20 h after a jump 10 h ago -> 10 h left.
  assert.equal(ida.cooldown_hours, 20);
  assert.equal(ida.jump_available, false);
  assert.equal(Date.parse(ida.next_jump_date), Math.floor(lastJumpMs / 1000) * 1000 + 20 * 3_600_000);
  assert.equal(ida.next_jump_date_local, toLocal(ida.next_jump_date));
  assert.equal(ida.hours_until_jump, 10);
  assert.equal(ida.home_station, NAMES[AMARR]);
  assert.deepEqual(ida.active_implants, [NAMES[10228]]);
  assert.equal(ida.jump_clone_count, 2);
  assert.deepEqual(ida.jump_clones, [
    { location: NAMES[AMARR], implants: [] },
    { name: "Trade", location: NAMES[JITA], implants: ["High-grade Snake Alpha"] },
  ]);

  // No skills / implants scope: base 24 h, jump 30 h ago -> available; implants null with a note.
  assert.equal(jon.cooldown_hours, 24);
  assert.equal(jon.jump_available, true);
  assert.equal(jon.next_jump_date, null);
  assert.equal(jon.hours_until_jump, 0);
  assert.equal(jon.active_implants, null);
  assert.match(jon.implants_note, /esi-clones\.read_implants\.v1/);
  assert.match(jon.cooldown_note, /esi-skills\.read_skills\.v1/);
  assert.equal(jon.home_station, null);

  assert.match(kai.error, /missing the esi-clones\.read_clones\.v1 scope/);
  assert.match(leo.error, /403/);
});
