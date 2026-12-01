import { EsiError } from "./esi.js";
import { type Context, PLEX_TYPE_ID, THE_FORGE_REGION_ID, marketRegionId, round } from "./tools.js";

/**
 * GET /markets/{region_id}/history?type_id=  (public, no scope)
 * Rows: { date, average, highest, lowest, order_count, volume }. Expires daily ~11:05 UTC.
 */

export interface HistoryRow {
  date: string; // YYYY-MM-DD
  average: number;
  highest: number;
  lowest: number;
  order_count: number;
  volume: number;
}

export const MAX_HISTORY_DAYS = 365;

const DAY_MS = 86_400_000;

/** First date (YYYY-MM-DD, UTC) of the calendar window of `days` days ending today. */
export const windowStart = (days: number, now = Date.now()) =>
  new Date(Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS).toISOString().slice(0, 10);

/** Daily history rows of a type in its market region; empty when ESI has none (404). */
export async function historyRows(ctx: Context, typeId: number): Promise<HistoryRow[]> {
  try {
    return (
      await ctx.esi.request<HistoryRow[]>(`/markets/${marketRegionId(typeId)}/history`, { query: { type_id: typeId } })
    ).data;
  } catch (err) {
    if (err instanceof EsiError && err.status === 404) return [];
    throw err;
  }
}

export async function marketHistory(ctx: Context, names: string[], days = 30, includeDaily = false) {
  const window = Math.min(Math.max(Math.round(days), 1), MAX_HISTORY_DAYS);
  const from = windowStart(window);

  const resolved = await ctx.names.typeIds(names);
  const unresolved = [...resolved].filter(([, v]) => !v).map(([k]) => k);

  const items = await Promise.all(
    [...resolved]
      .filter((e): e is [string, { id: number; name: string }] => e[1] !== null)
      .map(async ([query, t]) => {
        const isPlex = t.id === PLEX_TYPE_ID;
        const where = isPlex ? "on the global PLEX market" : "in The Forge";
        const base = {
          query,
          type_id: t.id,
          name: t.name,
          ...(isPlex && { region: "Global PLEX market", region_id: marketRegionId(t.id) }),
        };
        const rows = await historyRows(ctx, t.id);
        const inWindow = rows.filter((r) => r.date >= from).sort((a, b) => a.date.localeCompare(b.date));
        if (!inWindow.length) {
          return {
            ...base,
            days_with_data: 0,
            note: rows.length
              ? `No trades ${where} in the last ${window} days (last trade day: ${rows.reduce((a, r) => (r.date > a ? r.date : a), "")}).`
              : `No market history for this item ${where}.`,
          };
        }
        const first = inWindow[0];
        const last = inWindow[inWindow.length - 1];
        const n = inWindow.length;
        const totalVolume = inWindow.reduce((a, r) => a + r.volume, 0);
        return {
          ...base,
          first_date: first.date,
          last_date: last.date,
          last_average: last.average,
          average_price: round(inWindow.reduce((a, r) => a + r.average, 0) / n),
          volume_weighted_average: totalVolume ? round(inWindow.reduce((a, r) => a + r.average * r.volume, 0) / totalVolume) : null,
          lowest: Math.min(...inWindow.map((r) => r.lowest)),
          highest: Math.max(...inWindow.map((r) => r.highest)),
          avg_daily_volume: round(totalVolume / n),
          avg_daily_orders: round(inWindow.reduce((a, r) => a + r.order_count, 0) / n),
          change_pct: first.average ? round(((last.average - first.average) / first.average) * 100) : null,
          days_with_data: n,
          ...(includeDaily && { daily: inWindow }),
        };
      }),
  );

  return {
    region: "The Forge",
    region_id: THE_FORGE_REGION_ID,
    data_scope:
      "Daily statistics for the whole The Forge region (all stations and structures), not just Jita 4-4; PLEX rows (with their own region field) cover the global PLEX market. Today's row appears after the daily ESI update (~11:05 UTC).",
    days: window,
    from,
    averages_note:
      "average_price, avg_daily_volume and avg_daily_orders are averaged over days_with_data (days without trades have no row); change_pct compares the first and last daily average in the window.",
    items,
    unresolved,
  };
}
