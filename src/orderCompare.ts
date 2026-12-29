import { type MarketOrder, PLEX_TYPE_ID, round } from "./tools.js";

/**
 * Undercut detection for market_orders: compares one of the character's open orders
 * with the public order book of its region and type (GET /markets/{region_id}/orders).
 * Pure: no network, no clock.
 *
 * - Sell order: competes with the other sell orders at the same station / structure.
 * - Buy order: competes with the other buy orders a seller docked at that station /
 *   structure could sell to: orders at the same location, orders with range "region",
 *   and orders elsewhere in the same solar system whose range is wider than "station".
 *   Orders in other systems with a range in jumps are not counted (that needs routes).
 * - PLEX: the whole global PLEX market competes, wherever the order is.
 * - An equal price is not an undercut.
 * - A player structure none of whose orders are in the public book is private: the
 *   competing orders cannot be read, so no comparison is made.
 */

export interface OwnOrder {
  order_id: number;
  type_id: number;
  location_id: number;
  price: number;
  is_buy: boolean;
}

export type OrderComparison =
  | { best_price: number; outbid: false; orders_ahead: 0 }
  | { best_price: number; outbid: true; outbid_by: number; outbid_by_percent: number; orders_ahead: number; volume_ahead: number }
  | { best_price: null; outbid: null; compare_unavailable: string };

/** Player structures (Upwell) have item ids well above the static ranges. */
const isStructure = (id: number) => id >= 1_000_000_000_000;

export const PRIVATE_STRUCTURE_NOTE =
  "No order at this structure is in the public order book (its market is not public), so competing orders cannot be read.";

export function compareOrder(own: OwnOrder, book: readonly MarketOrder[]): OrderComparison {
  const plex = own.type_id === PLEX_TYPE_ID;
  const side = book.filter((x) => x.type_id === own.type_id && x.is_buy_order === own.is_buy);
  const here = book.filter((x) => x.location_id === own.location_id);

  if (!plex && isStructure(own.location_id) && here.length === 0) {
    return { best_price: null, outbid: null, compare_unavailable: PRIVATE_STRUCTURE_NOTE };
  }

  const system = here.find((x) => x.system_id !== undefined)?.system_id;
  const competes = (x: MarketOrder) =>
    plex ||
    x.location_id === own.location_id ||
    (own.is_buy && (x.range === "region" || (system !== undefined && x.system_id === system && x.range !== undefined && x.range !== "station")));
  const rivals = side.filter((x) => x.order_id !== own.order_id && competes(x));
  const ahead = rivals.filter((x) => (own.is_buy ? x.price > own.price : x.price < own.price));

  if (!ahead.length) return { best_price: own.price, outbid: false, orders_ahead: 0 };
  const prices = ahead.map((x) => x.price);
  const best = own.is_buy ? Math.max(...prices) : Math.min(...prices);
  const diff = Math.abs(best - own.price);
  return {
    best_price: best,
    outbid: true,
    outbid_by: round(diff),
    outbid_by_percent: own.price > 0 ? round((diff / own.price) * 100) : 0,
    orders_ahead: ahead.length,
    volume_ahead: ahead.reduce((a, x) => a + x.volume_remain, 0),
  };
}
