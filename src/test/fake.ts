/**
 * Offline ESI fixtures: a fake `fetch` for EsiClient plus a hand-built Context.
 * Nothing here touches the network, the keychain or the on-disk name cache.
 */
import type { CharacterRecord } from "../config.js";
import { EsiClient } from "../esi.js";
import { NameResolver } from "../names.js";
import { RefClient, type RefBlueprint } from "../ref.js";
import type { Context } from "../tools.js";
import { ZkbClient } from "../zkb.js";

export interface FakeReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface FakeRequest {
  method: string;
  /** Path plus query string, e.g. "/markets/10000002/history?type_id=34". */
  url: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  auth: string | null;
}

/** Returns a reply, or undefined for "no route" (answered with 404 and recorded in `unmatched`). */
export type Handler = (req: FakeRequest) => FakeReply | undefined;

export function fakeEsi(handler: Handler) {
  const calls: FakeRequest[] = [];
  const unmatched: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (headers["X-Compatibility-Date"] !== "2020-01-01") throw new Error("missing X-Compatibility-Date header");
    const req: FakeRequest = {
      method: init?.method ?? "GET",
      url: u.pathname + u.search,
      path: u.pathname,
      query: u.searchParams,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      auth: headers["Authorization"] ?? null,
    };
    calls.push(req);
    const reply = handler(req);
    if (!reply) {
      unmatched.push(`${req.method} ${req.url}`);
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    }
    const status = reply.status ?? 200;
    const body = reply.body ?? (status >= 400 ? { error: `fake ${status}` } : null);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  }) as typeof fetch;
  return { fetchImpl, calls, unmatched };
}

/**
 * Fake zKillboard: `handler` gets the path after /api (e.g. "/kills/characterID/1/")
 * and returns the JSON body, or undefined for 404.
 */
export function fakeZkb(handler: (path: string) => unknown) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    const path = u.pathname.replace(/^\/api/, "");
    calls.push(path);
    const body = handler(path);
    if (body === undefined) return new Response("<html>not found</html>", { status: 404 });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { client: new ZkbClient(fetchImpl, 60_000, 0), calls };
}

/** Fake EVE Ref: blueprint type id -> data; unknown ids answer 404, a number answers with that HTTP status. */
export function fakeRef(table: Record<number, RefBlueprint | number> = {}) {
  const calls: number[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const id = Number(new URL(String(input instanceof Request ? input.url : input)).pathname.split("/").pop());
    calls.push(id);
    const hit = table[id];
    if (hit === undefined) return new Response("{}", { status: 404 });
    if (typeof hit === "number") return new Response("fake failure", { status: hit });
    return new Response(JSON.stringify(hit), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { client: new RefClient(fetchImpl, 4, 0), calls };
}

/** Builds a Context around a fake ESI (and optionally a fake zKillboard and EVE Ref); tokens are fake strings per character. */
export function fakeContext(
  handler: Handler,
  characters: CharacterRecord[],
  zkbHandler: (path: string) => unknown = () => undefined,
  refTable: Record<number, RefBlueprint | number> = {},
) {
  const fake = fakeEsi(handler);
  const esi = new EsiClient(8, fake.fetchImpl);
  const zkb = fakeZkb(zkbHandler);
  const ref = fakeRef(refTable);
  const ctx: Context = {
    esi,
    names: new NameResolver(esi, null),
    zkb: zkb.client,
    ref: ref.client,
    characters: async () => characters,
    token: async (id) => `fake-token-${id}`,
  };
  return { ctx, ...fake, zkbCalls: zkb.calls, refCalls: ref.calls };
}

export const character = (id: number, name: string, scopes: string[]): CharacterRecord => ({
  id,
  name,
  scopes,
  addedAt: "2026-01-01T00:00:00Z",
});

/** Fake POST /universe/names over a fixed id → name table (404 like ESI if any id is unknown). */
export function namesReply(table: Record<number, string>, req: FakeRequest): FakeReply {
  const ids = req.body as number[];
  if (ids.some((id) => !(id in table))) return { status: 404, body: { error: "Ensure all IDs are valid before resolving." } };
  return { body: ids.map((id) => ({ id, name: table[id], category: "inventory_type" })) };
}

export const isoIn = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString().replace(/\.\d+Z$/, "Z");
