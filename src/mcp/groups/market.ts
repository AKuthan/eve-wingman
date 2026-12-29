import { z } from "zod";
import { HUB_NAMES, MAX_APPRAISE_LINES, appraise } from "../../appraise.js";
import { MAX_BUYBACK_PERCENT, buyback } from "../../buyback.js";
import { MAX_HISTORY_DAYS, marketHistory } from "../../market.js";
import { jitaPrices } from "../../tools.js";
import { type ToolGroup, view } from "../define.js";

const MAX_HISTORY_NAMES = 50;

const names = z
  .array(z.string().min(1).max(100))
  .min(1)
  .max(100)
  .describe(`Exact item names, e.g. ["Tritanium", "PLEX"] (at most ${MAX_HISTORY_NAMES} for view=history)`);
const text = z
  .string()
  .min(1)
  .max(50_000)
  .describe(`The list, one item per line, at most ${MAX_APPRAISE_LINES} lines; pass the user's paste unchanged, including tabs`);

/** Public market data: no login. */
export const market: ToolGroup = {
  name: "market",
  title: "Market prices, appraisal and history",
  intro: "Public EVE market data from ESI, no login needed: live Jita prices, appraisal of a pasted item list, price history and buyback quotes.",
  views: {
    prices: view({
      access: "public",
      legacyName: "jita_prices",
      title: "Jita 4-4 prices",
      description:
        "Live lowest sell and highest buy price at Jita IV - Moon 4 (Caldari Navy Assembly Plant) for the given item names, from ESI market orders in The Forge. PLEX is priced on the global PLEX market. Names must be exact EVE item names (case-insensitive).",
      args: { names },
      run: (ctx, a) => jitaPrices(ctx, a.names),
    }),
    appraise: view({
      access: "public",
      legacyName: "appraise",
      title: "Appraise an item list",
      description:
        'Prices a pasted item list (inventory copy, "Name x10", "10 Name", EFT fit ...) at one or more trade hubs: value when listed at the lowest sell price, value when sold at once into the buy orders (walking the order book), packaged volume, ISK per m3, and totals after market fees. Ore, ice and gas also get the value of their compressed / uncompressed form.',
      args: {
        text,
        hubs: z.array(z.enum(HUB_NAMES)).min(1).max(HUB_NAMES.length).optional().describe("Trade hubs to compare (default jita); the first one is used for the compression comparison"),
      },
      run: (ctx, a) => appraise(ctx, a.text, a.hubs),
    }),
    history: view({
      access: "public",
      legacyName: "market_history",
      title: "Market history (The Forge)",
      description:
        "Daily market statistics for The Forge region (region-wide, not only Jita 4-4) summarised per item over the last N days: last day's average, average price, lowest / highest, average daily volume and order count, percent change, days with data. PLEX uses the global PLEX market. Names must be exact EVE item names (case-insensitive).",
      args: {
        names,
        days: z.number().int().optional().describe(`Window in days, clamped to 1-${MAX_HISTORY_DAYS} (default 30)`),
        include_daily: z.boolean().optional().describe("Also return the daily rows (default false, keeps output short)"),
      },
      run: (ctx, a) => {
        if (a.names.length > MAX_HISTORY_NAMES) throw new Error(`market view=history takes at most ${MAX_HISTORY_NAMES} names.`);
        return marketHistory(ctx, a.names, a.days ?? 30, a.include_daily ?? false);
      },
    }),
    buyback: view({
      access: "public",
      legacyName: "buyback",
      title: "Buyback quote",
      description:
        'Prices a pasted item list (inventory copy, "Name x10", "10 Name" ...) for a buyback deal: each item at `percent` of the highest buy order at Jita 4-4, the payout per item and contract_price, the total to type into an item exchange contract. Use it when the user sells to (or buys from) someone at an agreed share of Jita buy, e.g. "85% of Jita buy".',
      args: {
        text,
        percent: z.number().gt(0).max(MAX_BUYBACK_PERCENT).describe("Agreed share of the Jita buy price in percent, e.g. 85"),
      },
      run: (ctx, a) => buyback(ctx, a.text, a.percent),
    }),
  },
};
