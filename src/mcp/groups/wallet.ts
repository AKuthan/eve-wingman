import { z } from "zod";
import { MAX_ACTIVITY_DAYS, walletActivity } from "../../activity.js";
import { wallet as walletBalance } from "../../character.js";
import { type ToolGroup, characterArg, view } from "../define.js";

export const wallet: ToolGroup = {
  name: "wallet",
  title: "Wallet balance and activity",
  intro: "ISK of the logged-in characters: the balance now, or where ISK came from and went.",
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
      args: {
        character: characterArg,
        days: z.number().int().optional().describe(`Window in days, clamped to 1-${MAX_ACTIVITY_DAYS} (default ${MAX_ACTIVITY_DAYS})`),
      },
      run: (ctx, a) => walletActivity(ctx, a.character, a.days ?? MAX_ACTIVITY_DAYS),
    }),
  },
};
