import { SCHEMATICS, type Schematic } from "./piSchematics.js";

/**
 * Plays one PI colony forward from its last ESI snapshot. Pure: no network, no clock.
 *
 * Mirrors the game's rules as far as ESI shows them: an extractor delivers at the end of each
 * cycle until its program expires, a factory takes its inputs when a cycle starts and delivers
 * at its end, products go to routed factories first and then to routed storage, and whatever
 * does not fit is lost. Nothing the player does after the snapshot (hauling, new programs) is known.
 */

export interface SimPin {
  pin_id: number;
  type_id: number;
  schematic_id?: number;
  expiry_time?: string;
  install_time?: string;
  last_cycle_start?: string;
  contents?: { type_id: number; amount: number }[];
  extractor_details?: { product_type_id?: number; cycle_time?: number; qty_per_cycle?: number };
  factory_details?: { schematic_id: number };
}

export interface SimRoute {
  source_pin_id: number;
  destination_pin_id: number;
  content_type_id: number;
  quantity: number;
}

export interface SimInput {
  pins: SimPin[];
  routes: SimRoute[];
  /** Start of the simulation, epoch ms (see snapshotTime). */
  start: number;
  /** Moment whose state is returned as `now`. */
  now: number;
  /** End of the simulation. */
  until: number;
  /** Unit volume of a commodity, m3. */
  volume: (typeId: number) => number;
  /** Capacity of a storage pin type, m3; 0 = unknown (never fills). */
  capacity: (typeId: number) => number;
}

export interface SimStorage {
  pin_id: number;
  type_id: number;
  capacity: number;
  usedStart: number;
  usedNow: number;
  usedEnd: number;
  contentsNow: Map<number, number>;
  /** Contents at `until`. */
  contentsEnd: Map<number, number>;
  /** First time something did not fit, epoch ms. */
  fullAt: number | null;
}

export interface SimResult {
  storages: SimStorage[];
  lostByNow: Map<number, number>;
  lostByEnd: Map<number, number>;
  /** Last time a factory finished a cycle, when nothing runs any more before `until`; null = still running or never ran. */
  productionEnds: number | null;
  /** No extractor or factory is running at `now`. */
  stoppedNow: boolean;
  /** Schematics missing from the table; their factories are not simulated. */
  unknownSchematics: number[];
}

// Dogma attributes ecuDecayFactor (1683) and ecuNoiseFactor (1687), the same for every extractor.
export const ECU_DECAY = 0.012;
export const ECU_NOISE = 0.8;

/** Units an extractor delivers in cycle `cycle` (0-based) of its program; `base` is ESI's qty_per_cycle. */
export function extractorOutput(base: number, cycleSeconds: number, cycle: number): number {
  const width = cycleSeconds / 900;
  const t = (cycle + 0.5) * width;
  const decayed = base / (1 + t * ECU_DECAY);
  const phase = base ** 0.7;
  const wave = (Math.cos(phase + t / 12) + Math.cos(phase / 2 + t / 5) + Math.cos(t / 2)) / 3;
  return Math.floor(width * decayed * (1 + ECU_NOISE * Math.max(wave, 0)));
}

/**
 * Moment the snapshot describes. Usually last_update; a cycle that started later shows
 * that the colony was recalculated after it.
 */
export function snapshotTime(lastUpdate: string, pins: SimPin[], now: number): number {
  const times = [lastUpdate, ...pins.map((p) => p.last_cycle_start)].map((t) => Date.parse(t ?? "")).filter((t) => t <= now);
  return times.length ? Math.max(...times) : now;
}

interface Extractor {
  kind: "extractor";
  id: number;
  product: number;
  base: number;
  cycleSeconds: number;
  install: number;
  expiry: number;
  next: number;
}

interface Factory {
  kind: "factory";
  id: number;
  schematic: Schematic;
  buffer: Map<number, number>;
  next: number;
}

interface Store {
  kind: "storage";
  id: number;
  typeId: number;
  capacity: number;
  contents: Map<number, number>;
  used: number;
  usedStart: number;
  fullAt: number | null;
}

/** Far beyond any real program; guards against malformed data. */
const MAX_EVENTS = 500_000;

const add = (m: Map<number, number>, k: number, n: number) => m.set(k, (m.get(k) ?? 0) + n);

export function simulateColony(input: SimInput): SimResult {
  const { start, now, until, volume } = input;
  const extractors: Extractor[] = [];
  const factories = new Map<number, Factory>();
  const stores = new Map<number, Store>();
  const unknown = new Set<number>();
  let lastFactoryEnd: number | null = null;

  for (const p of input.pins) {
    const schematicId = p.factory_details?.schematic_id ?? p.schematic_id;
    const contents = new Map<number, number>();
    for (const i of p.contents ?? []) add(contents, i.type_id, i.amount);
    if (p.extractor_details) {
      const d = p.extractor_details;
      const install = Date.parse(p.install_time ?? "");
      const expiry = Date.parse(p.expiry_time ?? "");
      if (!d.product_type_id || !d.qty_per_cycle || !d.cycle_time || !(install < expiry)) continue;
      const cycleMs = d.cycle_time * 1000;
      // Cycles that ended at or before the snapshot are already in it.
      const done = Math.max(0, Math.floor((start - install) / cycleMs));
      const next = install + (done + 1) * cycleMs;
      extractors.push({
        kind: "extractor",
        id: p.pin_id,
        product: d.product_type_id,
        base: d.qty_per_cycle,
        cycleSeconds: d.cycle_time,
        install,
        expiry,
        next: next <= expiry ? next : Infinity,
      });
    } else if (schematicId) {
      const schematic = SCHEMATICS.get(schematicId);
      if (!schematic) {
        unknown.add(schematicId);
        continue;
      }
      const end = Date.parse(p.last_cycle_start ?? "") + schematic.cycleSeconds * 1000;
      if (end <= start) lastFactoryEnd = Math.max(lastFactoryEnd ?? 0, end);
      factories.set(p.pin_id, { kind: "factory", id: p.pin_id, schematic, buffer: contents, next: end > start ? end : Infinity });
    } else {
      const used = [...contents].reduce((a, [t, n]) => a + n * volume(t), 0);
      stores.set(p.pin_id, {
        kind: "storage",
        id: p.pin_id,
        typeId: p.type_id,
        capacity: input.capacity(p.type_id) || Infinity,
        contents,
        used,
        usedStart: used,
        fullAt: null,
      });
    }
  }

  // Routes by "source:type"; several routes between the same two pins add up.
  const routes = new Map<string, Map<number, number>>();
  /** "factory:type" → storages it draws from. */
  const sources = new Map<string, Store[]>();
  for (const r of input.routes) {
    const key = `${r.source_pin_id}:${r.content_type_id}`;
    const dest = routes.get(key) ?? new Map<number, number>();
    add(dest, r.destination_pin_id, r.quantity);
    routes.set(key, dest);
    const from = stores.get(r.source_pin_id);
    if (from && factories.has(r.destination_pin_id)) {
      const k = `${r.destination_pin_id}:${r.content_type_id}`;
      const list = sources.get(k) ?? [];
      if (!list.includes(from)) list.push(from);
      sources.set(k, list);
    }
  }

  const lost = new Map<number, number>();
  const need = (f: Factory, typeId: number) =>
    (f.schematic.inputs.find((i) => i.typeId === typeId)?.quantity ?? 0) - (f.buffer.get(typeId) ?? 0);

  function deliver(sourceId: number, typeId: number, amount: number, t: number): void {
    let left = amount;
    const dest = [...(routes.get(`${sourceId}:${typeId}`) ?? [])];

    const toFactories = dest.map(([id]) => factories.get(id)).filter((f): f is Factory => !!f);
    toFactories.sort((a, b) => need(b, typeId) - need(a, typeId));
    for (const f of toFactories) {
      const n = Math.min(left, Math.max(need(f, typeId), 0));
      if (n > 0) {
        add(f.buffer, typeId, n);
        left -= n;
      }
    }

    const unit = volume(typeId);
    const toStores = dest
      .map(([id, quantity]) => ({ store: stores.get(id), quantity }))
      .filter((d): d is { store: Store; quantity: number } => !!d.store)
      .map((d) => ({ ...d, room: unit > 0 ? Math.max(0, Math.floor((d.store.capacity - d.store.used) / unit + 1e-6)) : Infinity }));
    // Least room first, so what does not fit there moves on to the others.
    toStores.sort((a, b) => Math.min(a.room, a.quantity) - Math.min(b.room, b.quantity));
    toStores.forEach((d, i) => {
      const share = Math.min(Math.ceil(left / (toStores.length - i)), d.quantity);
      const n = Math.min(share, d.room);
      if (n > 0) {
        add(d.store.contents, typeId, n);
        d.store.used += n * unit;
        left -= n;
      }
    });
    if (left > 0) {
      add(lost, typeId, left);
      for (const d of toStores) if (d.room < Math.min(d.quantity, amount)) d.store.fullAt ??= t;
    }
  }

  function fill(f: Factory): void {
    for (const { typeId } of f.schematic.inputs) {
      for (const s of sources.get(`${f.id}:${typeId}`) ?? []) {
        const have = s.contents.get(typeId) ?? 0;
        const n = Math.min(have, Math.max(need(f, typeId), 0));
        if (n <= 0) continue;
        if (have === n) s.contents.delete(typeId);
        else s.contents.set(typeId, have - n);
        s.used = Math.max(0, s.used - n * volume(typeId));
        add(f.buffer, typeId, n);
      }
    }
  }

  /** Idle factories with all inputs start; every factory keeps the inputs of its next cycle at hand. */
  function startFactories(t: number): void {
    for (const f of factories.values()) {
      fill(f);
      if (f.next !== Infinity || f.schematic.inputs.some((i) => need(f, i.typeId) > 0)) continue;
      for (const i of f.schematic.inputs) add(f.buffer, i.typeId, -i.quantity);
      f.next = t + f.schematic.cycleSeconds * 1000;
      fill(f);
    }
  }

  const nextEvent = () => {
    let t = Infinity;
    for (const x of extractors) t = Math.min(t, x.next);
    for (const f of factories.values()) t = Math.min(t, f.next);
    return t;
  };

  function runUntil(end: number): void {
    for (let i = 0; i < MAX_EVENTS; i++) {
      const t = nextEvent();
      if (t > end) return;
      for (const f of factories.values()) {
        if (f.next !== t) continue;
        f.next = Infinity;
        lastFactoryEnd = t;
        deliver(f.id, f.schematic.output.typeId, f.schematic.output.quantity, t);
      }
      for (const x of extractors) {
        if (x.next !== t) continue;
        const cycleMs = x.cycleSeconds * 1000;
        deliver(x.id, x.product, extractorOutput(x.base, x.cycleSeconds, Math.round((t - x.install) / cycleMs) - 1), t);
        x.next = t + cycleMs <= x.expiry ? t + cycleMs : Infinity;
      }
      startFactories(t);
    }
  }

  startFactories(start);
  runUntil(now);
  const atNow = new Map([...stores].map(([id, s]) => [id, { used: s.used, contents: new Map(s.contents) }]));
  const lostByNow = new Map(lost);
  const stoppedNow = nextEvent() === Infinity;
  runUntil(until);

  return {
    storages: [...stores.values()].map((s) => ({
      pin_id: s.id,
      type_id: s.typeId,
      capacity: Number.isFinite(s.capacity) ? s.capacity : 0,
      usedStart: s.usedStart,
      usedNow: atNow.get(s.id)!.used,
      usedEnd: s.used,
      contentsNow: atNow.get(s.id)!.contents,
      contentsEnd: new Map(s.contents),
      fullAt: s.fullAt,
    })),
    lostByNow,
    lostByEnd: lost,
    productionEnds: nextEvent() === Infinity ? lastFactoryEnd : null,
    stoppedNow,
    unknownSchematics: [...unknown],
  };
}
