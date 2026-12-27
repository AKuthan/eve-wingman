import { resolveList } from "./appraise.js";
import { structureAccess } from "./character.js";
import type { CharacterRecord, Scope } from "./config.js";
import { localTimeZone, toLocal } from "./time.js";
import { type Context, type JitaQuote, authOpts, findCharacters, hoursUntil, jitaQuotes, requireScope, round } from "./tools.js";

/**
 * buyback:   prices a pasted list at a percentage of the Jita 4-4 buy price (public data).
 * contracts: the characters' contracts, with the Jita 4-4 buy value of what is in them.
 *
 *   GET /characters/{id}/contracts                      esi-contracts.read_character_contracts.v1 (X-Pages)
 *   GET /characters/{id}/contracts/{contract_id}/items  same scope
 */

export const CONTRACT_SCOPE: Scope = "esi-contracts.read_character_contracts.v1";
export const DEFAULT_CONTRACT_DAYS = 30;
export const MAX_CONTRACT_DAYS = 90;
export const CONTRACT_ROW_LIMIT = 100;
export const MAX_BUYBACK_PERCENT = 200;
export const CONTRACT_STATES = ["open", "finished", "failed"] as const;
export type ContractState = (typeof CONTRACT_STATES)[number];

const buyMax = (q: JitaQuote | Error | undefined) => (q && !(q instanceof Error) ? q.buy_max : null);

function checkPercent(percent: number): void {
  if (!Number.isFinite(percent) || percent <= 0 || percent > MAX_BUYBACK_PERCENT) {
    throw new Error(`percent must be above 0 and at most ${MAX_BUYBACK_PERCENT}.`);
  }
}

// ---- buyback ---------------------------------------------------------------------------

export async function buyback(ctx: Context, text: string, percent: number) {
  checkPercent(percent);
  const { items, unresolved } = await resolveList(ctx, text);
  const ids = [...items.keys()];
  const [quotes, volumes] = await Promise.all([
    jitaQuotes(ctx, ids),
    Promise.all(ids.map((id) => ctx.names.typeInfo(id).then((i) => i.packagedVolume, () => 0))),
  ]);

  const rows = ids.map((id, i) => {
    const { name, quantity } = items.get(id)!;
    const q = quotes.get(id);
    const price = buyMax(q);
    const sell = q && !(q instanceof Error) ? q.sell_min : null;
    return {
      item: name,
      quantity,
      volume_m3: round(volumes[i] * quantity),
      jita_buy: price,
      jita_buy_total: price === null ? null : round(price * quantity),
      payout: price === null ? null : round((price * quantity * percent) / 100),
      jita_sell_total: sell === null ? null : round(sell * quantity),
      ...(q instanceof Error && { error: q.message }),
    };
  });
  rows.sort((a, b) => (b.payout ?? -1) - (a.payout ?? -1) || a.item.localeCompare(b.item));

  const priced = rows.filter((r) => r.payout !== null);
  const unpriced = rows.filter((r) => r.payout === null).map((r) => r.item);
  const sum = (f: (r: (typeof rows)[number]) => number | null) => round(priced.reduce((a, r) => a + (f(r) ?? 0), 0));
  const jitaBuy = sum((r) => r.jita_buy_total);
  return {
    note:
      "payout = quantity x highest buy order at Jita 4-4 x percent / 100; the order book is not walked, so very large stacks are worth less when really sold there. contract_price is the payout total in whole ISK, ready to type into an item exchange contract. Items without a Jita buy order are in no_buy_orders and count for nothing in the totals. jita_sell_total (lowest sell price) is only a comparison. Volumes are packaged.",
    percent,
    station: "Jita IV - Moon 4 - Caldari Navy Assembly Plant",
    contract_price: Math.round((jitaBuy * percent) / 100),
    jita_buy_total: jitaBuy,
    jita_sell_total: sum((r) => r.jita_sell_total),
    volume_m3: round(rows.reduce((a, r) => a + r.volume_m3, 0)),
    items: rows,
    ...(unpriced.length > 0 && { no_buy_orders: unpriced }),
    unresolved,
  };
}

// ---- contracts -------------------------------------------------------------------------

interface EsiContract {
  contract_id: number;
  issuer_id: number;
  issuer_corporation_id: number;
  assignee_id: number;
  acceptor_id: number;
  type: "unknown" | "item_exchange" | "auction" | "courier" | "loan";
  status: string;
  for_corporation: boolean;
  availability: string;
  date_issued: string;
  date_expired: string;
  date_accepted?: string;
  date_completed?: string;
  title?: string;
  price?: number;
  reward?: number;
  collateral?: number;
  buyout?: number;
  volume?: number;
  start_location_id?: number;
  end_location_id?: number;
}

interface EsiContractItem {
  record_id: number;
  type_id: number;
  quantity: number;
  /** -2 marks a blueprint copy. */
  raw_quantity?: number;
  is_included: boolean;
  is_singleton: boolean;
}

/** open: waiting or being carried out; finished: completed; failed: everything else. */
export function contractState(status: string): ContractState {
  if (status === "outstanding" || status === "in_progress") return "open";
  return status.startsWith("finished") ? "finished" : "failed";
}

export interface ContractOptions {
  character?: string;
  /** Case-insensitive part of the other party's name (issuer, assignee or acceptor). */
  counterparty?: string;
  state?: ContractState;
  days?: number;
  /** Agreed share of the Jita buy value; adds expected_price and difference. */
  percent?: number;
}

/** POST /universe/names rejects a whole batch for one unknown id; fall back to one id at a time. */
async function safeNames(ctx: Context, ids: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(ids.filter((id) => id > 0))];
  try {
    return await ctx.names.names(unique);
  } catch {
    const out = new Map<number, string>();
    for (const id of unique) {
      const one = await ctx.names.names([id]).catch(() => null);
      out.set(id, one?.get(id) ?? `#${id}`);
    }
    return out;
  }
}

export async function contracts(ctx: Context, opts: ContractOptions = {}) {
  if (opts.percent !== undefined) checkPercent(opts.percent);
  const days = Math.min(Math.max(Math.round(opts.days ?? DEFAULT_CONTRACT_DAYS), 1), MAX_CONTRACT_DAYS);
  const now = Date.now();
  const since = now - days * 86_400_000;
  const q = opts.counterparty?.trim().toLowerCase() || undefined;
  const chars = await findCharacters(ctx, opts.character);
  const own = new Set((await ctx.characters()).map((c) => c.id));

  const loaded = await Promise.all(
    chars.map(async (c) => {
      try {
        requireScope(c, CONTRACT_SCOPE);
        const all = await ctx.esi.getAllPages<EsiContract>(`/characters/${c.id}/contracts`, authOpts(ctx, c));
        return { c, list: all.filter((k) => k.status !== "deleted" && (contractState(k.status) === "open" || Date.parse(k.date_issued) >= since)) };
      } catch (err) {
        return { c, error: (err as Error).message ?? String(err) };
      }
    }),
  );

  const everything = loaded.flatMap((l) => l.list ?? []);
  const names = await safeNames(ctx, everything.flatMap((k) => [k.issuer_id, k.issuer_corporation_id, k.assignee_id, k.acceptor_id]));
  const name = (id: number) => (id > 0 ? names.get(id) ?? `#${id}` : null);
  const issuerName = (k: EsiContract) => name(k.for_corporation ? k.issuer_corporation_id : k.issuer_id)!;
  const role = (k: EsiContract, c: CharacterRecord) => (k.issuer_id === c.id ? "issuer" : k.acceptor_id === c.id ? "acceptor" : "assignee");

  const wanted = (k: EsiContract) =>
    (!opts.state || contractState(k.status) === opts.state) &&
    (!q || [issuerName(k), name(k.issuer_id), name(k.assignee_id), name(k.acceptor_id)].some((n) => n?.toLowerCase().includes(q)));
  const order = (a: EsiContract, b: EsiContract) =>
    CONTRACT_STATES.indexOf(contractState(a.status)) - CONTRACT_STATES.indexOf(contractState(b.status)) || Date.parse(b.date_issued) - Date.parse(a.date_issued);

  let budget = CONTRACT_ROW_LIMIT;
  let total = 0;
  const picked = loaded.map((l) => {
    const sorted = (l.list ?? []).filter(wanted).sort(order);
    total += sorted.length;
    const kept = sorted.slice(0, Math.max(budget, 0));
    budget -= kept.length;
    return { ...l, kept, cut: kept.length < sorted.length };
  });

  // Items of each item exchange / auction, once per contract even when two own characters see it.
  const itemJobs = new Map<number, Promise<EsiContractItem[] | Error>>();
  for (const { c, kept } of picked) {
    for (const k of kept) {
      if ((k.type !== "item_exchange" && k.type !== "auction") || itemJobs.has(k.contract_id)) continue;
      itemJobs.set(
        k.contract_id,
        ctx.esi
          .request<EsiContractItem[]>(`/characters/${c.id}/contracts/${k.contract_id}/items`, authOpts(ctx, c))
          .then((r) => r.data ?? [], (err: unknown) => (err instanceof Error ? err : new Error(String(err)))),
      );
    }
  }
  const itemsByContract = new Map<number, EsiContractItem[] | Error>();
  for (const [id, job] of itemJobs) itemsByContract.set(id, await job);
  const typeIds = [...itemsByContract.values()].flatMap((v) => (v instanceof Error ? [] : v.map((i) => i.type_id)));
  const [typeNames, quotes] = await Promise.all([safeNames(ctx, typeIds), jitaQuotes(ctx, typeIds)]);

  const seen = new Set<number>();
  const bucket = () => ({ count: 0, price_total: 0, jita_buy_value: 0 });
  const summary = {
    issued: { open: bucket(), finished: bucket(), failed: bucket() },
    received: { open: bucket(), finished: bucket(), failed: bucket() },
  };

  const characters = [];
  for (const { c, kept, cut, error } of picked) {
    if (error !== undefined) {
      characters.push({ character: c.name, error });
      continue;
    }
    const locations = await ctx.names.locations(
      kept.flatMap((k) => [k.start_location_id, k.end_location_id]).filter((x): x is number => !!x),
      await structureAccess(ctx, c),
    );
    const rows = kept.map((k) => {
      const state = contractState(k.status);
      const items = itemsByContract.get(k.contract_id);
      const list = items instanceof Error || !items ? [] : items;
      const given = list.filter((i) => i.is_included);
      let value: number | null = null;
      const unpriced: string[] = [];
      for (const i of given) {
        const price = i.raw_quantity === -2 ? null : buyMax(quotes.get(i.type_id));
        if (price === null) unpriced.push(typeNames.get(i.type_id) ?? `#${i.type_id}`);
        else value = (value ?? 0) + price * i.quantity;
      }
      const price = k.price ?? 0;
      const expected = value !== null && opts.percent !== undefined ? round((value * opts.percent) / 100) : null;

      if (k.type === "item_exchange" && !seen.has(k.contract_id)) {
        seen.add(k.contract_id);
        const b = summary[own.has(k.issuer_id) ? "issued" : "received"][state];
        b.count++;
        b.price_total += price - (k.reward ?? 0);
        b.jita_buy_value += value ?? 0;
      }

      return {
        contract_id: k.contract_id,
        type: k.type,
        status: k.status,
        state,
        ...(k.status === "outstanding" && Date.parse(k.date_expired) < now && { expired: true }),
        role: role(k, c),
        issuer: issuerName(k),
        ...(k.for_corporation && { issued_by: name(k.issuer_id), for_corporation: true }),
        assignee: name(k.assignee_id),
        acceptor: name(k.acceptor_id),
        availability: k.availability,
        ...(k.title && { title: k.title }),
        price,
        ...(k.reward ? { reward: k.reward } : {}),
        ...(k.collateral ? { collateral: k.collateral } : {}),
        ...(k.buyout ? { buyout: k.buyout } : {}),
        volume_m3: round(k.volume ?? 0),
        ...(k.start_location_id && { location: locations.get(k.start_location_id)! }),
        ...(k.end_location_id && k.end_location_id !== k.start_location_id && { destination: locations.get(k.end_location_id)! }),
        date_issued: k.date_issued,
        date_issued_local: toLocal(k.date_issued),
        date_expired: k.date_expired,
        date_expired_local: toLocal(k.date_expired),
        ...(state === "open" && { hours_left: hoursUntil(k.date_expired, now) }),
        ...(k.date_completed && { date_completed: k.date_completed, date_completed_local: toLocal(k.date_completed) }),
        ...(items instanceof Error && { items_error: items.message }),
        ...(list.length > 0 && {
          items: list.map((i) => ({
            item: typeNames.get(i.type_id) ?? `#${i.type_id}`,
            quantity: i.quantity,
            ...(i.raw_quantity === -2 && { blueprint_copy: true }),
            ...(!i.is_included && { requested: true }),
          })),
          jita_buy_value: value === null ? null : round(value),
          price_percent_of_jita_buy: value ? round((price / value) * 100, 1) : null,
          ...(expected !== null && { expected_price: expected, difference: round(price - expected) }),
          ...(unpriced.length > 0 && { not_valued: unpriced }),
        }),
      };
    });
    characters.push({ character: c.name, count: rows.length, contracts: rows, ...(cut && { truncated: true }) });
  }

  for (const side of Object.values(summary)) {
    for (const b of Object.values(side)) {
      b.price_total = round(b.price_total);
      b.jita_buy_value = round(b.jita_buy_value);
    }
  }
  const shown = CONTRACT_ROW_LIMIT - budget;
  return {
    timezone: localTimeZone(),
    note:
      "Contracts that are still open, plus those issued in the last `days`. state: open (outstanding or in progress), finished, failed (expired, rejected, cancelled ...); expired marks an outstanding contract past its end date. An item exchange is paid the moment it is accepted, so finished means paid. issuer is the corporation when for_corporation. jita_buy_value prices the items the issuer hands over at today's highest Jita 4-4 buy order (not the price on the day of the contract); price_percent_of_jita_buy is price against it. Blueprint copies and items without a buy order are in not_valued and count as 0. requested marks items the issuer wants in return. summary covers item exchanges only, each contract once: issued by the logged-in characters / received from others; price_total is price minus reward.",
    days,
    state: opts.state ?? null,
    counterparty: opts.counterparty ?? null,
    percent: opts.percent ?? null,
    row_limit: CONTRACT_ROW_LIMIT,
    rows_shown: shown,
    total_rows: total,
    ...(shown < total && { truncated: true }),
    summary,
    characters,
  };
}
