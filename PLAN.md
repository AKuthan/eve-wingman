# eve-mcp v2 development plan

Order: Phase 1 → Phase 2 → Phase 3. `npm run test:verbose` must be green at the end of each phase.

## General rules

- Don't write endpoint paths, parameters or response fields from memory. First download the
  `https://esi.evetech.net/meta/openapi.json` schema and read the relevant path from it.
  The endpoint notes below were taken from the schema on 2026-11-22; verify them anyway.
- All ESI calls go through the existing `EsiClient` (`src/esi.ts`); caching, rate limiting and
  pagination logic live there. Don't use `fetch` directly.
- id → name lookups go through `NameResolver` (`src/names.ts`); new static lookups
  (e.g. structure names) are added there as cached methods.
- Keep Node 18.12 compatibility: don't upgrade `typescript@5.9` or `jose@5`.
- In MCP mode stdout is reserved for the protocol; log only via `console.error`.
- Do NOT run `eve-mcp login` (it opens a browser). Code that needs auth is verified with
  fixture tests using a fake `fetchImpl`.
- Refresh tokens stay in the keychain only; don't add code that writes a token to a file.
- Don't make git commits.
- Tool outputs follow the existing style: JSON with `snake_case` fields, `isError` on errors.
- `node_modules` was not carried over: run `npm install` first.

## Phase 1 — PI enrichment (no new scopes)

Source: `pins[].contents` (`type_id`, `amount`) in the `GET /characters/{character_id}/planets/{planet_id}`
response is already returned but not used.

1. Add a per-colony `storage` to the `pi_colonies` output: the `contents` of pins that are NOT
   extractors or factories (launchpad, storage, command center) are summed by type
   → `[{ item, amount }]`, sorted by amount descending.
2. Optional `with_value: boolean` parameter for `pi_colonies`. If given, each storage row gets
   `jita_sell` and `jita_buy` unit prices plus `sell_value` / `buy_value`; per-colony and
   per-character totals are returned too.
   - Split the price logic in `tools.ts` into an internal function that works with type_id
     (`jitaPrices` converts names → ids and calls it); the PI side uses the same function
     without a name round trip. One request per type (the cache already merges them).
3. New tool `pi_expiring(within_hours?: number = 24, character?: string)`:
   returns, from all characters' extractors, those that have expired or will expire within
   `within_hours`, as one flat list sorted by expiry ascending:
   `{ character, system, planet, product, expiry_time, hours_left, expired }`.
   Colonies with no extractor installed / no `expiry_time` are also listed under
   `idle_colonies`. If one character fails, the others are still returned.
   - Extract the colony fetch + parse code into a function shared with `pi_colonies`.

Tests:
- Fixture test with a fake `fetchImpl` (`src/test/pi.test.ts`): 2 characters, a few colonies;
  storage aggregation, `with_value` totals, `pi_expiring` ordering and the `within_hours`
  filter, the case where one character gets 403.
- Add `pi_expiring` to the live smoke tests (skipped if there are no characters).

## Phase 2 — Market history (no login needed)

Endpoint: `GET /markets/{region_id}/history?type_id=` (type_id required, no scope).
Response row: `date, average, highest, lowest, order_count, volume`.

New tool `market_history(names: string[], days?: number = 30, include_daily?: boolean)`:
- Region The Forge (10000002). The data is region-wide, NOT specific to the Jita station; the
  output should have a field saying so.
- Per-item summary: last day's average, `days`-day average price, low / high, average daily
  volume, average daily order count, percent change from start to end of the period, number
  of days with data.
- If `include_daily` is true, daily rows are returned too; off by default (keep output short).
- `days` is clamped to 1–365. An item with no history (empty array or 404) is not an error;
  it comes back with a `note`. Unresolved names go under `unresolved`.

Tests: live smoke — 30 days for Tritanium, volume > 0, price > 0; an unknown name lands in
`unresolved`; the second call doesn't hit the network.

## Phase 3 — New scopes (all at once)

No character has logged in yet, so widening the scope list now costs nothing.

`SCOPES` (`src/config.ts`) is extended with these (all read-only):

| Scope | Endpoint |
|---|---|
| `esi-skills.read_skillqueue.v1` | `GET /characters/{id}/skillqueue` |
| `esi-wallet.read_character_wallet.v1` | `GET /characters/{id}/wallet` (response is a plain number) |
| `esi-markets.read_character_orders.v1` | `GET /characters/{id}/orders` |
| `esi-assets.read_assets.v1` | `GET /characters/{id}/assets` (paginated, `X-Pages`) |
| `esi-industry.read_character_jobs.v1` | `GET /characters/{id}/industry/jobs` |
| `esi-universe.read_structures.v1` | `GET /universe/structures/{structure_id}` (player structure names) |

Shared infrastructure:
- `requireScope(character, scope)`: if missing from `CharacterRecord.scopes`, fail without
  touching the network with "character X lacks scope Y, log in again with `eve-mcp login`".
- In multi-character tools errors are isolated per character (as in `pi_colonies`).
- Location name resolution (`NameResolver`): stations and systems → `POST /universe/names`;
  player structures → `/universe/structures/{id}` (needs a token; 403 = no access →
  returns `"Structure #<id>"` and the negative result is cached too, so the error limit isn't burned).

Tools:
1. `skill_queue(character?)` — per character: skill currently training + target level +
   finish, total queue finish time, number of queued skills, `paused` / `empty` flags.
   Entries whose `finish_date` has passed are dropped; no `finish_date` means the queue is paused.
2. `wallet(character?)` — balance per character + total.
3. `market_orders(character?)` — open orders: item name, buy/sell, price, remaining/total
   volume, location name, expiry (`issued` + `duration` days). For orders at Jita 4-4,
   compare with the current order book: `best_price` and `outbid: boolean`.
   Orders at other locations are not compared.
4. `assets(character?, search?: string)` — assets can be thousands of rows:
   - with `search`: items whose type name matches, grouped by location, with quantities.
   - without it: a per-location summary (number of distinct types, total quantity).
   - Items inside containers/ships (`location_type: item`) are attributed to the root
     location by following the parent `item_id` chain.
   - At most 200 rows of output; if cut, `truncated: true` and the total count.
5. `industry_jobs(character?)` — active jobs: activity name (verify the `activity_id` mapping
   from the schema/docs), product name, runs, end date, hours left, status.
   Jobs with `status: ready` are flagged separately.

Tests: a fixture test with a fake `fetchImpl` for each tool (parsing, missing-scope error,
character isolation, assets parent-chain resolution and truncation) + a live smoke test
(skipped if there are no characters or the scope is missing).

## When finishing

- `README.md`: tool table, scope list for the application registration, and a note that the
  scope list changed and every character must log in again.
- The scope list in the `src/cli.ts` help text comes from `SCOPES`, so it updates by itself;
  check it.
- The `package.json` test scripts must run all test files.
- Final report: what was added per phase, test results (passed / skipped / remaining), parts
  that couldn't be verified live, deviations from the plan and why.
