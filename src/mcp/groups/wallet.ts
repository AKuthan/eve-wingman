import { z } from "zod";
import { MAX_ACTIVITY_DAYS, walletActivity } from "../../activity.js";
import { wallet as walletBalance } from "../../character.js";
import { walletIncome } from "../../income.js";
import { type ToolGroup, characterArg, view } from "../define.js";

const days = z.number().int().optional().describe(`Window in days, clamped to 1-${MAX_ACTIVITY_DAYS} (default ${MAX_ACTIVITY_DAYS})`);

export const wallet: ToolGroup = {
  name: "wallet",
  title: "Wallet balance, activity and income",
  intro: "ISK of the logged-in characters: the balance now, where ISK came from and went, and income by source with bounty ISK per hour.",
  defaultView: "balance",
  views: {
    balance: view({
      access: "character",
      legacyName: "wallet",
      title: "Wallet balance",
      description: "ISK wallet balance per character and the total across them.",
      args: { character: characterArg },
      run: (ctx, a) => walletBalance(ctx, a.character),
    }),
    activity: view({
      access: "character",
      legacyName: "wallet_activity",
      title: "Wallet activity and sales",
      description: `Where ISK came from and went over the last N days (max ${MAX_ACTIVITY_DAYS}), from the wallet journal and market transactions: income, expenses, net, fees and taxes, totals per journal ref_type, and market sales / purchases per item (quantity, ISK, average price). top_sold ranks items sold across all characters.`,
      args: { character: characterArg, days },
      run: (ctx, a) => walletActivity(ctx, a.character, a.days ?? MAX_ACTIVITY_DAYS),
    }),
    income: view({
      access: "character",
      legacyName: "wallet_income",
      title: "Income by source and bounty ISK per hour",
      description: `Income breakdown over the last N days (max ${MAX_ACTIVITY_DAYS}), from the wallet journal only: income, expenses and net per source group (bounties, missions, market, contracts, planetary, industry, insurance, other) and per local day, per character and combined. ISK moved between the user's own characters is listed as own_transfers and not counted as income. Bounty payouts are chained into sessions (start, end, total, ISK per hour) with the best single payout and the systems they were earned in; ISK per hour is an estimate from payout times.`,
      args: { character: characterArg, days },
      run: (ctx, a) => walletIncome(ctx, a.character, a.days ?? MAX_ACTIVITY_DAYS),
    }),
  },
};
