import { z } from "zod";
import { DEFAULT_FORECAST_HOURS, MAX_FORECAST_HOURS, piColonies, piExpiring, piForecast, piStorage } from "../../pi.js";
import { type ToolGroup, characterArg, view } from "../define.js";

export const pi: ToolGroup = {
  name: "pi",
  title: "Planetary Interaction",
  intro: "Planetary Interaction (PI) colonies of the logged-in characters: what each colony does, which extractors need a restart, how full the storage is and when it gets full.",
  views: {
    colonies: view({
      access: "character",
      legacyName: "pi_colonies",
      title: "Planetary Interaction colonies",
      description:
        "Lists planetary colonies for one or all logged-in characters: system, planet, planet type, extractor products with expiry times, what factories produce, and what is stored in launchpads / storage / command centers. With with_value, storage is priced at Jita 4-4 (sell and buy) with per-colony and per-character totals.",
      args: {
        character: characterArg,
        with_value: z.boolean().optional().describe("Add Jita 4-4 unit prices and ISK values to storage rows (default false)"),
      },
      run: (ctx, a) => piColonies(ctx, a.character, a.with_value ?? false),
    }),
    expiring: view({
      access: "character",
      legacyName: "pi_expiring",
      title: "Expiring PI extractors",
      description:
        "One flat list, soonest first, of PI extractor programs (all or one character) that have expired or expire within within_hours, plus colonies with no running extractor (idle_colonies). A failing character does not hide the others.",
      args: {
        character: characterArg,
        within_hours: z.number().min(0).max(24 * 365).optional().describe("Look-ahead window in hours (default 24)"),
      },
      run: (ctx, a) => piExpiring(ctx, a.within_hours ?? 24, a.character),
    }),
    storage: view({
      access: "character",
      legacyName: "pi_storage",
      title: "PI storage fill levels",
      description:
        "Fill level of every non-empty PI launchpad, storage facility and command center (all or one character), fullest first: used and total m3, fill_percent and contents per structure. Use it to find storage that is full or nearly full. Amounts are as of each colony's last_update, not projected to now, so a colony not viewed recently may be fuller. A failing character does not hide the others.",
      args: {
        character: characterArg,
        min_fill_percent: z.number().min(0).max(100).optional().describe("Only structures at least this full, e.g. 80 (default 0: all non-empty ones)"),
      },
      run: (ctx, a) => piStorage(ctx, a.character, a.min_fill_percent ?? 0),
    }),
    forecast: view({
      access: "character",
      legacyName: "pi_forecast",
      title: "PI storage and production forecast",
      description:
        "Estimated state of every PI colony (all or one character), simulated forward from the last ESI snapshot: storage fill now, when each launchpad / storage gets full (full_at), when extraction and production end, and what is lost because it does not fit. Soonest full first. Use it for questions about the present or future; view=storage only has the snapshot.",
      args: {
        character: characterArg,
        hours: z.number().optional().describe(`How far to look ahead, clamped to 1-${MAX_FORECAST_HOURS} (default ${DEFAULT_FORECAST_HOURS})`),
      },
      run: (ctx, a) => piForecast(ctx, a.character, a.hours),
    }),
  },
};
