# EVE Wingman

Ask your AI assistant about your EVE Online characters, and see them all on one local dashboard. EVE Wingman is a read-only MCP server for Claude, Cursor, VS Code and other MCP clients. It runs on your own PC; nothing is hosted.

> EVE Wingman is an unofficial community tool and is not affiliated with CCP Games. EVE Online and all related marks belong to CCP hf.
>
> © 2014 CCP hf. All rights reserved. "EVE", "EVE Online", "CCP", and all related logos and images are trademarks or registered trademarks of CCP hf.

**[Try the live demo](https://akuthan.github.io/eve-wingman/)**: the dashboard with made-up characters, no login.

[![EVE Wingman dashboard, PI tab](docs/screenshots/pi.png)](https://akuthan.github.io/eve-wingman/)

- **Ask about your characters.** 13 read-only tools (and three ready-made [prompts](#prompts)): PI colonies and forecasts, skills and skill plans, wallet, income by source, mining ledger, market orders, contracts, blueprints and build profit, LP store value, appraisals at five trade hubs, in-game notifications, your own kills and losses.
- **Know what is around you.** PvP profiles of pilots and groups, how dangerous a system or a route is, and a kill radar that notifies you when watched pilots kill near your characters.
- **See everything at a glance.** A local [dashboard](#dashboard) for all your characters: extractors about to end, full storage, paused skill queues, outbid orders.
- **Your data stays on your PC.** It runs locally, asks only for read scopes, and keeps tokens in the OS credential store.

More screenshots: [Characters](docs/screenshots/characters.png), [Wallet & Trading](docs/screenshots/market.png), [Radar](docs/screenshots/radar.png).

[![npm](https://img.shields.io/npm/v/eve-wingman)](https://www.npmjs.com/package/eve-wingman)

[![AKuthan/eve-wingman MCP server](https://glama.ai/mcp/servers/AKuthan/eve-wingman/badges/score.svg)](https://glama.ai/mcp/servers/AKuthan/eve-wingman)

EVE Wingman is listed in the [Glama MCP directory](https://glama.ai/mcp/servers/AKuthan/eve-wingman), where you can browse its tools and see its quality score.

[![EVE Wingman MCP server](https://mcprush.com/badge/eve-wingman-mcp/card.svg)](https://mcprush.com/to/eve-wingman-mcp?ref=badge)

## Quick start

You need [Node.js](https://nodejs.org) (press the big **LTS** download button and install it; version 22 or newer). EVE Wingman is [on npm](https://www.npmjs.com/package/eve-wingman), so there is nothing to download or build yourself: `npx` fetches it the first time it runs.

**1. Add EVE Wingman to your AI client.** Pick yours:

<details open>
<summary><b>Claude Desktop</b></summary>

Settings → Developer → **Edit Config**, put this in `claude_desktop_config.json`, then quit and reopen Claude:

```json
{
  "mcpServers": {
    "eve-wingman": {
      "command": "npx",
      "args": ["-y", "eve-wingman"]
    }
  }
}
```

If the file already has an `mcpServers` block, add only the `"eve-wingman": { … }` part inside it.

*Experimental, Windows only:* instead of the above, download [`eve-wingman-win32-x64.mcpb`](https://github.com/AKuthan/eve-wingman/releases/latest/download/eve-wingman-win32-x64.mcpb) from the [latest release](https://github.com/AKuthan/eve-wingman/releases/latest) and install it on Claude's Extensions page: Settings → **Extensions**, or in the new look Settings → **Desktop app** → Extensions → **Manage**. There, use Advanced settings → **Install Extension…** or drag the file onto the page. Leave the Client ID field empty, then ask Claude to "set up EVE Wingman". Double-clicking the file does not work on every Claude version.

</details>

<details>
<summary><b>Claude Code</b></summary>

```powershell
claude mcp add --scope user eve-wingman -- npx -y eve-wingman
```

</details>

<details>
<summary><b>Cursor</b></summary>

Put this in `~/.cursor/mcp.json` (Windows: `%USERPROFILE%\.cursor\mcp.json`), or use Settings → MCP → **Add new MCP server**:

```json
{
  "mcpServers": {
    "eve-wingman": {
      "command": "npx",
      "args": ["-y", "eve-wingman"]
    }
  }
}
```

</details>

<details>
<summary><b>VS Code</b> (GitHub Copilot agent mode)</summary>

```powershell
code --add-mcp '{\"name\":\"eve-wingman\",\"type\":\"stdio\",\"command\":\"npx\",\"args\":[\"-y\",\"eve-wingman\"]}'
```

or run **MCP: Open User Configuration** from the Command Palette and add:

```json
{
  "servers": {
    "eve-wingman": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "eve-wingman"]
    }
  }
}
```

</details>

<details>
<summary><b>Any other MCP client</b></summary>

A local (stdio) server with command `npx` and arguments `-y eve-wingman`.

</details>

**2. Say: "Set up EVE Wingman".** Your assistant walks you through the rest with the `setup` tool:

- The first time, you create a free EVE application at <https://developers.eveonline.com/applications> (about two minutes, once). The assistant gives you the exact values to type; you paste back the **Client ID**. There is no secret key or password to hand over.
- Then EVE's own sign-in page opens in your browser. Sign in and pick a character. Repeat for each character you want.

**3. Ask away**, or say "open my EVE dashboard".

Prefer a terminal, or no AI client at all? This does the same setup as questions and answers, then opens the dashboard:

```powershell
npx eve-wingman
```

Prices, market history, pilot and system intel and the kill radar work with no setup at all.

## Try asking

| Area | Ask |
|---|---|
| Planets (PI) | "Which of my extractors end in the next 12 hours, and which storage is nearly full?" |
| Market | "What is this worth in Jita and in Amarr?" (then paste your inventory) |
| Characters | "When do my skill queues end, and is any of them paused?" |
| Wallet | "Where did my ISK come from in the last 30 days?" |
| Industry | "Which of my blueprints are most profitable to build right now?" |
| Trading | "Which of my market orders have been outbid?" |
| Loyalty points | "What is the best ISK per LP for my Sisters of EVE points?" |
| Intel | "Who is Some Pilot Name, and is that pilot dangerous?" |
| Travel | "How dangerous is the route from Jita to Amarr right now?" |
| Radar | "Is it safe where my characters are?" |
| Setup | "Set up EVE Wingman" / "Log in another character" / "Open my EVE dashboard" |

## Tools

13 read-only tools. A tool that covers several things takes a `view` argument that says which one to return, e.g. `pi` with `view: "expiring"`; the other arguments in its row apply to that view. Tools without a view are called as they are. One more tool, `setup`, is not a game data query: it guides the first run (last row).

| Tool | Arguments | What it does | Login needed |
|---|---|---|---|
| `market`, view `prices` | `names[]` | Lowest sell / highest buy at Jita IV - Moon 4 (60003760), from The Forge (10000002) orders. PLEX: best orders on the global PLEX market | No |
| `market`, view `appraise` | `text, hubs?` | Prices a pasted item list (inventory copy, `Name x10`, `10 Name`, EFT fit; up to 500 lines) at Jita (default), Amarr, Dodixie, Rens and / or Hek: value listed at the lowest sell price, value sold at once into the buy orders at the hub station (walking the order book), packaged volume, ISK per m3, totals after sales tax and broker fee (logged-in character with the lowest fees). Ore, ice and gas also get their compressed / uncompressed form at the first hub. Names it does not know are in `unresolved` | Only for own fees |
| `market`, view `history` | `names[], days?, include_daily?` | Summary of The Forge region's daily market history (last day average, period average, low / high, average daily volume and order count, percent change). Region-wide data, not just Jita 4-4; PLEX uses the global PLEX market. `days` 1–365, default 30; daily rows with `include_daily` | No |
| `market`, view `buyback` | `text, percent` | Prices a pasted item list for a buyback deal: every item at `percent` of the highest buy order at Jita 4-4 (the order book is not walked), the payout per item and `contract_price`, the total in whole ISK to type into an item exchange contract. Items without a Jita buy order are listed in `no_buy_orders` and count for nothing | No |
| `intel`, view `pilot` | `name, kind?` | Public PvP profile of a character, corporation or alliance from [zKillboard](https://zkillboard.com) and ESI: corp / alliance, security status, all-time kills / losses / ISK / danger ratio; from the latest 200 kills, where they hunt (regions, systems, high / low / null), what they kill, ships flown, groups they fly with, median fleet size and the last 10 kills; from the latest 200 losses, who kills them. `kind` picks character / corporation / alliance when a name is ambiguous | No |
| `intel`, view `system` | `system, routes_to?, my_group?` | How dangerous a solar system is: security, region, stargates (`dead_end` with one gate), ESI kills and jumps in the last hour, and from zKillboard's latest 200 kills there: player kills in 24 h / 7 d / 30 d, NPC-only kills, internal kills (every player attacker in the victim's own group, e.g. practice fights; left out of the player counts), the groups that do the killing, what gets killed and the last 10 kills. `my_group` (your corporation or alliance) leaves your group's kills on outsiders out of the threat lists and reports your losses and who caused them. `routes_to` (up to 10 systems) adds the shortest jump count to each | No |
| `intel`, view `route` | `from, to, prefer?, avoid?, hours?, my_group?` | How dangerous a trip is: the stargate route between two systems (`prefer` shortest / secure / insecure, `avoid` up to 20 systems) and for every system on it security, ESI kills and jumps in the last hour and zKillboard player kills in the last `hours` (1–168, default 24) with the groups that did the killing. The summary has high / low / null counts, the first low / null-sec system, the hot systems, the groups killing along the route and the jump count of the other route preferences. On routes over 30 systems only 30 are looked up on zKillboard (null-sec, then low-sec, then the busiest high-sec). A system with 200 or more kills in the window is marked `capped` (the count is a minimum). `my_group` works as in view `system` | No |
| `lp_offers` | `corporation?, character?, basis?, min_daily_volume?, limit?` | LP store offers ranked by ISK per LP when the reward is sold at Jita 4-4: after ISK cost, required items (at Jita sell), sales tax and, for `basis` `sell`, broker fee (from the logged-in character with the lowest fees; standings ignored). The unit price is never above the 30-day average in The Forge. Blueprint copies, rewards without market orders and rewards trading less than `min_daily_volume` a day (default 1) are left out and counted under `skipped`. Without `corporation`: up to 5 corporations where you hold at least 10,000 LP, which can take about half a minute on the first call | Only for LP held and own fees |
| `radar_check` | `watch?, jumps?, minutes?` | Where your characters are right now, read from the game's own Local chat logs on this PC (no login, no ESI scope), and the recent kills around them: kills by watched alliances / corporations / pilots within `jumps` stargate jumps (default 5) of a character, and kills by anyone in a character's own system, in the last `minutes` (default 60). `priority` marks a kill by a pilot who is on the watch list by name. `watch` defaults to the list saved with `eve-wingman radar set`. See [Kill radar](#kill-radar) | No |
| `pi`, view `colonies` | `character?, with_value?` | Colonies: system, planet, type, extractor product + expiry, what the factories produce, launchpad / storage / command center contents (`storage`). With `with_value`, stored goods are valued at Jita sell / buy and colony and character totals are returned. All characters if none given | Yes |
| `pi`, view `expiring` | `within_hours?, character?` | Extractors that have expired or will expire within `within_hours` (default 24) in one list, sorted by expiry; colonies with no running extractor under `idle_colonies` | Yes |
| `pi`, view `storage` | `character?, min_fill_percent?` | Fill level of every non-empty launchpad, storage facility and command center, fullest first: used / total m3, percent and contents per structure. `min_fill_percent` (default 0) keeps only the fuller ones. Amounts are from the last time the colony was viewed in the game client | Yes |
| `pi`, view `forecast` | `character?, hours?` | **Experimental: not yet verified against in-game amounts.** Estimated state of every colony, simulated from its last ESI snapshot with the game's extraction formula, factories and routes: storage fill now and at the end of the forecast, when each structure gets full, when extraction and production end, and what is lost. `hours` 1–336, default 72. Anything done in the game after the snapshot (`as_of`) is unknown | Yes |
| `skills`, view `trained` | `character, filter?` | Skill names and levels, optionally filtered by name | Yes |
| `skills`, view `queue` | `character?` | Skill in training + target level + finish, queue end, number of queued skills, `paused` / `empty` | Yes |
| `skills`, view `plan` | `target, level?, character?` | What is still missing to use a ship or item, or to reach `level` of a skill: the missing skill levels in a valid training order (prerequisites first), with skill points and estimated training time left for each and in total. Levels already trained are skipped and levels in the skill queue are marked `in_queue` with their finish time; `can_use_now` lists the characters that already meet the target. Requirements, skill ranks and attributes are read live from ESI type data and kept in memory. Training time uses the character's current attributes (no boosters; an Alpha character trains at half that speed); if the attributes cannot be read, only skill points are given. `target` is an exact name; `level` (1-5) is needed for a skill and not allowed otherwise. Example: *"What does Dana still need to train to fly a Sabre, and how long will it take?"* | Yes |
| `wallet`, view `balance` (default) | `character?` | ISK balance per character and total | Yes |
| `wallet`, view `activity` | `character?, days?` | Wallet journal and market transactions over the last `days` (1–30, default 30): income, expenses, net, fees and taxes, totals per journal `ref_type`, and sold / bought items (quantity, ISK, average price). `top_sold` ranks sales across all characters. ISK moved between your own logged-in characters is reported as `transfers_between_own_characters` and left out of income / expenses | Yes |
| `wallet`, view `income` | `character?, days?` | Income by source over the last `days` (1–30, default 30), from the wallet journal alone. `groups`: income, expenses, net and entry count for `bounties` (bounty and ESS payouts), `missions`, `market` (sales, purchases, escrow, broker fees, sales tax), `contracts`, `planetary` (import / export taxes, command centers), `industry` (job fees, reprocessing tax), `insurance`, `other`, and `own_transfers` (ISK moved between your own logged-in characters: listed, but never counted in income / expenses / net). `by_day`: the same per local day. `bounties`: number of payouts, their ISK, the best single payout, the systems they were earned in, and `session_list` (start, end, minutes, payouts, total, ISK per hour; newest first, up to 20 per character). All of it per character and combined under `totals`. **ISK per hour is an estimate from payout times**, not from time played: bounties are paid about every 20 minutes, payouts at most 40 minutes apart count as one session, and a session starts 20 minutes before its first payout. Amounts are after corporation tax | Yes |
| `market_orders` | `character?` | Open buy / sell orders: item, price, remaining / total volume, location, expiry. Undercut detection: each order is compared with the public orders for the same item at the same station / structure (buy orders also with region-wide orders and wider-than-station orders in the same system; PLEX with the global PLEX market). `outbid` (`false` = still the best price, an equal price does not count), `best_price`, and when outbid `outbid_by` (ISK), `outbid_by_percent`, `orders_ahead`, `volume_ahead`. An order in a player structure whose market is not public gets `outbid: null` and `compare_unavailable` instead of a guess. One order-book request per region and item, cached 5 minutes | Yes |
| `assets` | `character?, search?` | With `search`: matching items grouped by location (items inside containers / ships are attributed to their station / structure). Without `search`: a per-location summary. At most 200 rows, `truncated` if cut | Yes |
| `industry`, view `jobs` | `character?` | Active industry jobs: activity, product, runs, end date, hours left, status; jobs ready for delivery are flagged `ready` | Yes |
| `industry`, view `blueprints` | `character?, search?, kind?` | Blueprints: original (BPO) or copy (BPC), runs left on copies, ME / TE, count and the station / structure they are in (containers and ships resolved through the asset list when `esi-assets.read_assets.v1` is granted). `search` filters by name, `kind` is `original` or `copy`. Identical blueprints in one place are one row with `count`. At most 200 rows, `truncated` if cut | Yes |
| `industry`, view `blueprint_cost` | `character?, search?, system?, basis?, limit?, with_materials?` | What building from the blueprints you own costs and returns, most profitable first. Materials, product and build time per run come from [EVE Ref](https://everef.net) reference data (only type ids are sent); quantities use the blueprint's own ME per job. Materials are bought at the lowest Jita 4-4 sell price; the product is sold at Jita 4-4 after sales tax and, for `basis` `sell` (default), broker fee. Copies get `per_run` and a `total` over every run on hand across characters; originals get `per_run`. `system` adds an estimated job cost: estimated item value x (that system's manufacturing cost index + 4% SCC surcharge). Structure and rig bonuses and the facility tax are not included. `thin_market` marks a product whose best buy order is under 60% of its lowest sell price, where the sell price may never be paid. `profit` is null when a material or the product has no Jita price (`missing_prices`); blueprints without manufacturing data are listed under `skipped`. Without `search` every blueprint is priced, which can take about a minute on the first call. `limit` 1-100, default 25 | Yes |
| `industry`, view `mining` | `character?, days?, with_value?` | The ESI mining ledger over the last `days` (1–30, default 30; ESI keeps about 30): date, solar system, ore and quantity, with totals per character, per ore, per day and per system, and totals across characters. With `with_value`, the ore is priced as mined at Jita 4-4 sell and buy (today's prices); ores without a price are listed in `unpriced`. Dates are EVE days in UTC. At most 200 detail rows, newest first; totals cover everything | Yes |
| `contracts` | `character?, counterparty?, state?, days?, percent?` | Contracts (item exchange, courier, auction) that are still open, plus those issued in the last `days` (1–90, default 30): status, `state` (`open` / `finished` / `failed`), issuer / assignee / acceptor, price, reward, location, expiry and the items inside. Items the issuer hands over are valued at today's highest Jita 4-4 buy order (`jita_buy_value`, `price_percent_of_jita_buy`); with `percent` each contract also gets `expected_price` and `difference` for a deal at that rate. `counterparty` filters by part of the other party's name. `summary` totals the item exchanges waiting to be accepted and the finished (paid) ones, issued and received. At most 100 rows | Yes |
| `character`, view `clones` | `character?` | Home station, jump clones (location, implants), implants of the active clone, last clone jump and when the next one is possible (24 h minus 1 h per Infomorph Synchronizing level) | Yes |
| `character`, view `standings` | `character?` | NPC standings toward factions, corporations and agents: raw, effective after Connections / Diplomacy, and the highest agent level each one unlocks (L2 1.0, L3 3.0, L4 5.0, L5 7.0) | Yes |
| `character`, view `loyalty_points` | `character?` | Loyalty points per NPC corporation, largest first, and the per-corporation sum across characters | Yes |
| `character`, view `notifications` | `character?, days?, category?, attention_only?, limit?` | In-game notifications, read-only: nothing is marked as read. `attention` lists what needs a look first, newest first and once per event even when several characters received it: structures, starbases and customs offices under attack, reinforced or destroyed, fuel alerts, war declarations, corporation applications and membership or CEO changes, sovereignty and moon extraction events (`level` `critical` = attacks and wars). The rest is listed per character. Every row has a readable `title`, the time and the parsed `details` (system, structure, who, timers). `days` 1-90 (default 7), `category` one of `structure` / `war` / `customs_office` / `corporation` / `sovereignty` / `moon` / `other`, `limit` 1-200 per character (default 30). ESI keeps about the last 500 notifications and refreshes them every 10 minutes | Yes |
| `character`, view `killmails` | `character?, kind?, days?, limit?` | The characters' own recent kills and losses, newest first: ship, system and security, time, number of attackers, zKillboard link. A loss also lists who got the final blow, the fitted modules by slot, drones, implants and cargo (with what dropped), and `estimated_value` at the current lowest Jita 4-4 sell prices (blueprint copies count as 0, items without Jita orders are named in `unpriced`). `kind` `all` (default) / `losses` / `kills`, `days` 1-90 (default 30), `limit` 1-50 per character (default 10); at most the newest 100 killmails per character are looked at | Yes |
| `mail` | `character?, mail_id?, search?, unread_only?, limit?` | In-game mail, read-only: nothing is sent, deleted or marked as read. Without `mail_id`: the newest mail headers per character (time, sender, recipients, subject, read flag), newest first; `search` matches the subject or the sender's name, `unread_only` keeps unread mail, `limit` 1-50 (default 20); with a filter up to 200 mails are looked through. With `character` and `mail_id`: the text of that mail as plain text (at most 20,000 characters) | Yes |
| `setup` | `client_id?, profile?, action?` | First-run setup and status, the only tool that is not a game data query: what is configured and the next step; `client_id` saves the Client ID of your EVE application; `action` `login` opens EVE's sign-in page in the browser to add a character; `action` `dashboard` opens the [dashboard](#dashboard). It writes only EVE Wingman's own config file | No |

Time fields (`expiry_time`, `finish_date`, `queue_finish_date`, `end_date`, `issued`, `expires`, `last_update`, `next_jump_date`, `last_clone_jump_date`, `last_transaction_date`, `timestamp`, `since`, `date_issued`, `date_expired`, `date_completed`, `time`, and the timers inside a notification's `details` such as `reinforce_exit_time`) stay in UTC; each comes with a `_local` twin giving the same instant in local time (e.g. `"2026-11-24T01:30:00+03:00"`). The zone used is in the top-level `timezone` field of the output.

Character names are case-insensitive; part of a name is enough if it is unique. In multi-character tools one character's error (e.g. a missing scope) does not affect the others; that character gets an `error` field.

### Prompts

Three MCP prompts chain the tools for the routines people repeat. In Claude Desktop they are under the "+" menu, in Claude Code they are slash commands (`/mcp__eve-wingman__pi_round`). They only read.

| Prompt | Arguments | What it asks Claude to do |
|---|---|---|
| `pi_round` | `character?` | Plan a PI round: extractors that expired or expire within a day, storage that is full or filling up, and what to haul from which planet, most urgent first |
| `undock_brief` | `from, to, my_group?` | A threat brief before a trip: kills near your characters (`radar_check`), the route system by system, the hottest systems and who is doing the killing, with a go / wait / other route verdict |
| `weekly_review` | `character?, days?` | Income, expenses and best sellers over the last `days` (default 7), outbid market orders, open contracts and industry jobs ready for delivery, as a to-do list |

### Tool names before 0.2.0

Version 0.2.0 merged 32 tools into 13; nothing was removed and the output of each view is what the old tool returned. Tools not listed here kept their name and arguments.

| Before | Now |
|---|---|
| `jita_prices`, `appraise`, `market_history`, `buyback` | `market` with view `prices`, `appraise`, `history`, `buyback` |
| `pilot_intel`, `system_threat`, `route_threat` | `intel` with view `pilot`, `system`, `route` |
| `pi_colonies`, `pi_expiring`, `pi_storage`, `pi_forecast` | `pi` with view `colonies`, `expiring`, `storage`, `forecast` |
| `character_skills`, `skill_queue`, `skill_plan` | `skills` with view `trained`, `queue`, `plan` |
| `wallet`, `wallet_activity`, `wallet_income` | `wallet` with view `balance` (default), `activity`, `income` |
| `industry_jobs`, `blueprints`, `blueprint_cost`, `mining_ledger` | `industry` with view `jobs`, `blueprints`, `blueprint_cost`, `mining` |
| `jump_clones`, `standings`, `loyalty_points`, `notifications`, `killmails` | `character` with view `clones`, `standings`, `loyalty_points`, `notifications`, `killmails` |

Claude reads the tool list at the start of every conversation, so it follows the new names by itself. What you may need to edit by hand: permission rules that name a tool (`mcp__eve-wingman__pi_expiring` becomes `mcp__eve-wingman__pi`) and saved or scheduled prompts that spell out an old name. To keep the old names listed next to the new ones for one more release, set `EVE_WINGMAN_LEGACY_TOOLS=1` in the server's environment; they will be removed in the release after 0.2.0.

## Setup in detail

Everything in [Quick start](#quick-start) can also be done by hand.

### Commands

`npx eve-wingman <command>` works everywhere. To type just `eve-wingman <command>`, and for the scheduled tasks below, install it once:

```powershell
npm install -g eve-wingman
```

| Command | What it does |
|---|---|
| `eve-wingman` | In a terminal: the guided setup, then the dashboard. Started by an AI client: the MCP server |
| `eve-wingman setup` | The guided setup |
| `eve-wingman setup --client-id <id> [--profile pi\|full] [--port <n>]` | Save the Client ID and profile without questions |
| `eve-wingman login` | Log in one character (a browser opens) |
| `eve-wingman list` / `logout "Character Name"` | Show / remove characters |
| `eve-wingman dashboard` | The [dashboard](#dashboard) |
| `eve-wingman doctor` | Check the setup |
| `eve-wingman help` | Every command |

### Your EVE application

EVE's login needs a registered application. It is free and yours alone: <https://developers.eveonline.com/applications> → **Create New Application**

- Connection type: **Authentication & API Access**
- Callback URL: `http://localhost:8642/callback` (another port: `setup --port 9000`, and register the callback URL to match)
- Scopes, every one used read-only. For planets only (the `pi` profile) the first is enough; EVE names it "manage planets", but EVE Wingman only reads:
  - `esi-planets.manage_planets.v1`
  - `esi-skills.read_skills.v1`
  - `esi-skills.read_skillqueue.v1`
  - `esi-wallet.read_character_wallet.v1`
  - `esi-markets.read_character_orders.v1`
  - `esi-assets.read_assets.v1`
  - `esi-industry.read_character_jobs.v1`
  - `esi-universe.read_structures.v1` (for player structure names)
  - `esi-clones.read_clones.v1`
  - `esi-clones.read_implants.v1`
  - `esi-characters.read_loyalty.v1`
  - `esi-characters.read_standings.v1`
  - `esi-characters.read_blueprints.v1`
  - `esi-mail.read_mail.v1`
  - `esi-contracts.read_character_contracts.v1`
  - `esi-characters.read_notifications.v1`
  - `esi-killmails.read_killmails.v1`
  - `esi-industry.read_character_mining.v1`

Copy only the **Client ID**. No client secret is needed or ever asked for; the PKCE flow is used.

### Profiles

The **profile** decides which scopes a login asks for:

| Profile | Scopes | What works |
|---|---|---|
| `full` (what the guided setup suggests) | the whole list above | Everything |
| `pi` | `esi-planets.manage_planets.v1` | PI tools, extractor alerts, and a dashboard with only the PI tab |

```powershell
eve-wingman setup --profile full
```

After switching to `full`, log in again for every character. Switching to `pi` does not reduce the access of a character that is already logged in: a login that would do so is refused, so log that character out first (`eve-wingman logout <character>`). `logout` removes the token from this computer only; revoke it at EVE under <https://developers.eveonline.com/authorized-apps>.

### Characters

One login per character (4 accounts → 4 times), by any of: asking your assistant to "log in another character", the **Log in character** button on the [dashboard](#dashboard), or `eve-wingman login`. To switch between accounts you may need to log out of EVE in the browser or use a private window (`eve-wingman login` prints the login link to the terminal).

<details>
<summary>Upgrading an older installation: scopes added since the first version</summary>

> **Scope list changed (v2).** If your application was registered with the old two scopes, add the full list above on the developer page. Every character that logged in before must log in **again** with `eve-wingman login`; the old token lacks the new scopes and the related tools return a "missing scope" error for that character. `eve-wingman list` shows each character's scopes.

> **Scope list changed (v3).** `character` view `clones` needs `esi-clones.read_clones.v1` and `esi-clones.read_implants.v1`. Add both to the application on the developer page, then run `eve-wingman login` again for every character. Until then it (and the dashboard's Jump clones panel) shows a "missing scope" error for that character; all other tools keep working.

> **Scope list changed (v4).** `character` view `loyalty_points` needs `esi-characters.read_loyalty.v1` and view `standings` needs `esi-characters.read_standings.v1`. Add both to the application on the developer page, then run `eve-wingman login` again for every character.

> **Scope list changed (v5).** `industry` view `blueprints` (and the dashboard's Blueprints panel) needs `esi-characters.read_blueprints.v1`. Add it to the application on the developer page, then run `eve-wingman login` again for every character. Until then that character shows a "missing scope" error there; all other tools keep working.

> **Scope list changed (v6).** `mail` needs `esi-mail.read_mail.v1`. Add it to the application on the developer page, then run `eve-wingman login` again for every character whose mail you want to read. Until then `mail` shows a "missing scope" error for that character; all other tools keep working.

> **Scope list changed (v7).** `contracts` (and the dashboard's Contracts panel) needs `esi-contracts.read_character_contracts.v1`. Add it to the application on the developer page, then run `eve-wingman login` again for every character. Until then that character shows a "missing scope" error there; all other tools, `market` view `buyback` included, keep working.

> **Scope list changed (v8).** `character` view `notifications` needs `esi-characters.read_notifications.v1` and view `killmails` needs `esi-killmails.read_killmails.v1` (so do the dashboard's Notifications and Recent losses panels). Add both to the application on the developer page, then run `eve-wingman login` again for every character (or use **Log in again** on the dashboard). Until then those two views show a "missing scope" error for that character; all other tools keep working.

> **Scope list changed (v9).** `industry` view `mining` (and the dashboard's Mining panel) needs `esi-industry.read_character_mining.v1`. Add it to the application on the developer page, then run `eve-wingman login` again for every character. Until then that character shows a "missing scope" error there; all other tools keep working.

</details>

### Check the setup: `doctor`

```powershell
eve-wingman doctor
```

Shows the config folder in use (and why it was chosen), any other config copies (identical or different), whether the client ID is set, each character's scopes, missing scopes, and whether it has a token in the OS credential store. Token values are never printed; only present / missing is reported.

### Config folder (Windows and Claude Desktop)

Claude Desktop is a packaged (MSIX) app: `%APPDATA%` writes from processes running inside it are redirected to `%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming\eve-wingman`, while a normal terminal sees the real `%APPDATA%\eve-wingman`. To avoid two separate configs, the folder is chosen like this on Windows (the same physical folder in every process):

1. `EVE_WINGMAN_CONFIG_DIR`, if set, always wins.
2. If the `config.json` seen under `%APPDATA%` is byte-identical to a package copy, that package copy.
3. If there is no config under `%APPDATA%` and exactly one package copy, that package copy (so a `login` from a terminal writes to the file the server inside Claude reads).
4. If the `%APPDATA%` copy **differs** from the package copy, a warning naming both files is written to stderr; with a single package copy that one is used (it is what the server inside Claude reads), with several, `%APPDATA%`. Merge the copies and delete one, or set `EVE_WINGMAN_CONFIG_DIR`.
5. If there is no config and several package copies, none is picked silently: a warning is printed and `%APPDATA%` is used.
6. Otherwise `%APPDATA%\eve-wingman`. Behaviour on macOS and Linux is unchanged.

## Extractor alerts (Windows)

`eve-wingman notify` uses the same data as `pi` view `expiring` to find extractors that have expired or will expire within 2 hours (`--hours`), and view `forecast` to find storage estimated to be full or to get full in that time, and shows a single Windows notification for all of them (times in local time). A full storage is notified once per look at the colony in the game. Each extractor program is notified only once; reinstalling an extractor (new expiry time) counts as a new program. If a character fails (e.g. revoked token) that is notified too, at most once a day.

Manual try (shows no notification, writes no state):

```powershell
eve-wingman notify --dry-run
```

Register with Task Scheduler (every 30 minutes, only while logged on; no console window opens):

```powershell
eve-wingman notify-task install
```

Options: `--every <minutes>` (default 30), `--hours <hours>` (default 2). Status: `eve-wingman notify-task status`, removal: `eve-wingman notify-task remove`.

Files written to the config folder (none secret): `notify-state.json` (notified programs), `notify.log` (summary of task runs), `notify-launcher.vbs` (the hidden-window launcher the task runs). If a notification fails, state is not saved and it is retried on the next run. The Claude desktop app is a packaged (MSIX) app: `%APPDATA%` writes from processes inside it are redirected under `%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming`, which Task Scheduler does not see. `notify-task install` finds the config's physical location, writes the launcher there and sets `EVE_WINGMAN_CONFIG_DIR` to it in the task; the install output shows the folder used.

The task runs the copy of EVE Wingman that installed it, by its full path. Install the tasks from a permanent copy (`npm install -g eve-wingman`), not through `npx`, whose copy can be cleared; if that copy moves, run `notify-task install` again.

## Kill radar

`eve-wingman radar` tells you when your enemies are killing near you. It never touches the game client: it only reads the chat log files the client writes to `Documents\EVE\logs\Chatlogs` ("Log chat to file" in the chat settings, on by default) and asks zKillboard and ESI for public data.

- **Where you are** comes from the Local chat log, which records every system change. Every character whose client wrote a chat log in the last 12 hours counts; no login is needed, so it also works for characters that are not logged in to EVE Wingman.
- **Watched kills**: new kills by an alliance, corporation or pilot on your watch list within reach (default 5 stargate jumps) of any of your characters.
- **Priority kills**: a kill by a pilot you watch by name (not only through a corporation or alliance) leads the notification, marked `⚠ PİLOT` in the title, even when another kill is nearer.
- **Kills in your own system** by anyone (NPC-only kills and kills inside one group are left out). Turn off with `--local-kills off`.
- **Chat**: lines written by someone other than your own characters, in any logged channel, that contain a keyword or a watched name.

```
eve-wingman radar set --watch "Some Alliance" --watch "Some Corp" --keyword neut --jumps 5
eve-wingman radar set --add-watch "Some Pilot" --remove-watch "Some Corp"
eve-wingman radar show        # settings and where your characters are, no notification
eve-wingman radar --dry-run   # what would be notified
eve-wingman radar             # one check: one Windows notification for everything new
eve-wingman radar-task install            # run the check every 2 minutes (--every <minutes>, 1-60)
eve-wingman radar-task status | remove
```

`--watch` and `--keyword` replace the saved list; `--add-watch` and `--remove-watch` change it one name at a time, and `--add-watch` checks with ESI that the name exists. Names must be exact; at most 10 are watched. Every kill and chat line is notified once (`radar-state.json` in the config folder; task runs are summarised in `radar.log`). The first run reports no chat history.

Limits: zKillboard receives a kill some minutes after it happens, so the radar shows where hostiles were just active, not who is in local now. A character that logged off less than 12 hours ago is still watched, at the system it left from. Wormhole systems have no stargate route, so there only same-system kills are reported. If the chat logs are somewhere else, set `--chatlogs <dir>` or `EVE_CHATLOG_DIR`.

## Dashboard

A local web page that shows all logged-in characters at a glance, without opening EVE or Claude. Game data is read-only; the only actions on the page are logging in a character and editing the radar's watch list:

```powershell
eve-wingman dashboard
```

Options: `--port <n>` (default 8643), `--no-open` (only print the URL instead of opening the default browser). Stop with Ctrl+C.

At the top there is one tile per character, always visible: the time left on the extractor that ends next and its planet, plus what needs attention (extractors that have expired or have less than 3 h left, stopped colonies, storage at 80% or more, an empty or paused skill queue, jobs ready for delivery, contracts to accept, market orders that were outbid, kills near the character from the radar, missing permissions, load errors). Click one of these to go to it.

The page is in English or Turkish: it starts in the browser's language, and the selector at the top right changes it (the choice is kept in the browser).

Below the tiles are four tabs. A number on a tab is how many things in it need attention, also when the tab is not selected. The selected tab is part of the URL (`#/pi`, `#/characters`, `#/market`, `#/radar`), so it survives a reload and can be bookmarked; arrow keys move between tabs.

1. **PI.** One row per planet: character, planet, every extractor with its end time (local) and live countdown, the estimated fill level of every non-empty launchpad, storage facility and command center at the time of the last update (hover one for its contents and the level when viewed) with the time left until it is full, and how long ago the colony was viewed in the game client ("As of"; the estimate starts there, hover for the exact time). If the forecast fails, the levels from that moment are shown instead. Sort by **Ends soonest** (stopped colonies first) or **Fullest**. A planet is red when an extractor has expired or has less than 3 h left, no program is running, or a storage is at 80% or more or full within 3 h; yellow below 24 h (extractor or full storage) or from 60%. Planets without extractors are shown as factory planets and not as a problem. Below the planets, *Weekly commitment* appears once one is saved with `eve-wingman commitment set` (see below): for each promised item, what this week's contracts hold, what is in the hangars and on the planets now, the share on hand, and what there will be at the end of the week, with a status from *Delivered* to *Short*.
2. **Characters.** *Skill queues*: the current skill and level and time until the queue ends; empty and paused queues are highlighted. *Industry jobs*: jobs ready for delivery are highlighted; the rest show their remaining time. *Mining*: what each character mined in the last 30 days, with its value at Jita 4-4, the top ores and the most recent days. *Blueprints*: one collapsible card per character with its BPO / BPC totals; each row shows the kind, runs left, ME / TE, count and location, and a name filter narrows all cards at once. *Blueprint profit*: what building from those blueprints costs and returns at Jita 4-4, most profitable first (materials, revenue, profit and margin; every run on hand for copies, one run for originals), with a switch between selling the product at once into buy orders and by sell order. Products with a thin market or a missing price are marked. It is priced when the tab is opened, which can take about a minute the first time. *Jump clones*: countdown to the next clone jump (or "Jump ready"), home station, active implants, and each jump clone with its implants.
3. **Wallet & Trading.** *Market prices*: type an item name or paste a list (inventory copy, `Name x10`, EFT fit; at most 30 lines) to see its price at Jita, Amarr, Dodixie, Rens and Hek side by side, with the best hub highlighted and a total per hub. A switch chooses between buying (lowest sell order) and selling (highest buy order). Below it, the last 30 days in The Forge: average price, range, daily volume, and how today's Jita price compares with the average. *Wallet*: balance per character and the total. Last 30 days: sales, purchases, fees and taxes, wallet net; the top 10 items sold across all characters; and sales / purchases / net per character. *Income by source*: income, expenses and net for the last 30 days, split into bounties, missions, market, contracts, planetary, industry, insurance and other (transfers between your own characters are shown but not counted), with an estimated bounty ISK per hour, the best payout and the systems it came from. **Contracts**: ISK in item exchanges waiting for the buyer, paid to you, waiting for you and paid by you, and one row per contract with the other party, status, price, its share of today's Jita buy value and the end date. A contract somebody issued to you that is still open raises a chip on your character tile and counts in the tab badge. *Market orders*: every open sell and buy order with its price, the quantity left, the time until it expires, and whether it still has the best price at its station or structure or was outbid (by which price, and how many orders are ahead; hover for the difference). An order in a structure whose market is not public shows *No comparison*; the totals show the value on sale, the ISK in escrow and the number of outbid orders.
4. **Radar.** On top, **Notifications**: the in-game notifications of the last 3 days that need a look (structure, starbase or customs office under attack or reinforced, war declared, corporation applications, moon extraction), once per event with the characters that received it, red while fresh or while a timer runs, with a countdown to the end of a reinforcement or to a moon chunk being ready; the other notifications are folded below. Then **Recent losses**: each character's losses of the last 14 days with the estimated value; open one to see the final blow and what was fitted. Both show on the character's tile and in the tab's number. Below them, the [kill radar](#kill-radar) without waiting for a notification: where each of your characters is (from the game's Local chat logs on this PC) and for how long, the saved watch list (pilots watched by name in red), and the kills near you in the last hour: when, system and security, distance and the character it is near, who did it, the victim (a link to zKillboard) and the value. Kills by a pilot watched by name and kills in a character's own system come first and are red. It refreshes every 2 minutes while the page is visible; kills near a character also show on its tile and in the tab's number. It only reads: no notification is raised and the radar task's state is not changed. The watch list can be changed here: the × on a name removes it, and the box below adds an exact name after checking that it exists (the same as `radar set --add-watch` / `--remove-watch`). *Intel lookup* asks zKillboard about an exact name: for a pilot, corporation or alliance the all-time totals, where it is active, ships flown, who it flies with and its latest kills, with a button that adds it to the watch list; for a solar system the last hour, player kills in 24 hours / 7 days / 30 days, its gates, who kills there and the latest kills. Systems and groups in a result can be clicked to look them up.

### Weekly commitment

If you deliver the same goods every week, save the list once and the PI tab tracks it:

```powershell
eve-wingman commitment set --item "Water=26880" --item "Reactive Metals=6720" --to "Buyer Name" --exclude "Some Character"
eve-wingman commitment show
eve-wingman commitment clear
```

`--item` is repeated per item (exact item name, at most 30). `--to` counts only contracts with a party whose name contains that text; `--exclude` (repeatable) leaves a character's stock and contracts out; `--label` names the list. `show` prints the saved list and this week's numbers. A week runs from Monday 00:00 to the next Monday 00:00 local time. Contracts are the item exchange contracts the counted characters issued this week (finished = delivered, still open = in a contract); hangars are every stack of the item among the characters' assets; planets are simulated like `pi` view `forecast`, now and at the end of the week if nothing is touched in the game. A character whose login lacks the assets or contracts scope is left out of that part and named under the table. The list is stored in `config.json`; nothing is sent anywhere.

### Logging in from the dashboard

**Log in character** (top right) adds a new character or renews the permissions of an existing one. Characters whose login lacks scopes this version needs are listed under **Missing permissions** above the tiles (click to open), with the missing scopes and a **Log in again** button. Add those scopes to your application on the EVE developer page first (see Setup); EVE rejects scopes the application does not have.

- The dashboard server opens EVE's sign-in page in your default browser, exactly like `eve-wingman login`, and the page waits up to 5 minutes for the result: success, failure or timeout. After a success the data is reloaded.
- EVE decides which character you get: you pick it on EVE's page. If it is not the one whose button you pressed, the page says so.
- Only one login can run at a time (there is one callback port). Pressing the button again while one is running reopens its sign-in page; a login running in a terminal is reported as "callback port is in use".
- The sign-in link is not shown on the page or in the terminal, because it contains the login's `state`. To use a private window, run `eve-wingman login` in a terminal instead.
- A Claude session that is already running keeps its old access token for up to 20 minutes, so a newly granted permission may work there only after that or after restarting Claude.

The page re-fetches every 5 minutes; there is also a Refresh button. A character's error (for example a missing scope) is shown on that character's card and does not break the rest of the page.

Data comes from one JSON endpoint, `GET /api/summary`, which combines what the tools return, in their usual shape: `pi` views `expiring` (all extractors), `storage` and `forecast` (keys `pi`, `pi_storage`, `pi_forecast`), `skills` view `queue` (`skill_queue`), `industry` views `jobs`, `blueprints` and `mining` (30 days, with values; keys `industry`, `blueprints`, `mining`), `wallet` views `balance`, `activity` and `income` (30 days; `wallet`, `wallet_activity`, `wallet_income`), `character` views `clones` (`clones`), `notifications` (last 3 days) and `killmails` (key `losses`: losses only, last 14 days, 5 per character) and `market_orders` (`orders`), `pi_commitment` (`{ "configured": false }` until a commitment is saved), plus `logins` (each character's missing scopes), `generated_at`, `generated_at_local` and `timezone`. If a whole section fails, its key holds `{ "error": "<message>" }`. The result is cached in memory for 60 s, and dropped when a login ends. `POST /api/login` starts a login and `GET /api/login/status` reports it. `GET /api/blueprint-cost?basis=sell|buy` returns the output of `blueprint_cost` for every blueprint (top 50 rows, no job cost) plus `generated_at`; it is loaded apart from the summary because the first run is slow, cached per basis for 15 minutes, dropped when a login ends and not offered in the `pi` profile. `GET /api/market?q=<list>` returns the output of `appraise` for the list (one item per line, at most 30 lines) at all five hubs, plus `history` (the output of `market_history` for the priced items, 30 days) and `generated_at`; it is not offered in the `pi` profile. `GET /api/radar` returns the output of `radar_check` with the saved radar settings plus `generated_at`; it asks zKillboard, so it is loaded apart from the summary, cached for 2 minutes and not offered in the `pi` profile. It raises no notification and does not touch the radar's state file. `GET /api/intel?kind=entity|system&q=<exact name>` returns the output of `pilot_intel` or `system_threat` plus `lookup` and `generated_at`; `POST /api/radar/watch` with `{ "add": "<name>" }` or `{ "remove": "<name>" }` changes the saved watch list and returns it; neither is offered in the `pi` profile. `GET /api/health` returns `{ "ok": true }`. The front end in `web/` is plain HTML/CSS/JS with no build step; open it with `?sample` to use `web/sample-summary.json`, `web/sample-blueprint-cost.json`, `web/sample-market.json`, `web/sample-radar.json` and `web/sample-intel.json` instead of live data (logging in and changing the watch list are turned off there).

The dashboard is for this computer only:

- It listens on `127.0.0.1` only.
- Requests whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` are refused (DNS rebinding protection).
- Only GET / HEAD are accepted, except `POST /api/login` and `POST /api/radar/watch`. Those require the dashboard's own `Origin`, a random token created at each server start in the `X-Eve-Wingman-Csrf` header, and a JSON body, so other web sites cannot start a login or change the watch list.
- No CORS headers are sent, and the page cannot be shown in a frame (`X-Frame-Options: DENY`, `frame-ancestors 'none'`).
- Static file paths cannot leave `web/`.
- The page loads nothing from outside (Content-Security-Policy `default-src 'self'`) and sends data nowhere.
- EVE tokens, the authorization URL and code, `state` and the PKCE verifier never appear in responses or logs; login failures are reported as fixed codes.

## Public demo

`node scripts/build-demo.mjs` builds a static copy of the dashboard in `_site/` that shows only the made-up sample data and has no login. The **Publish demo** workflow deploys it to GitHub Pages; it runs only when started by hand, and Pages must be enabled in the repository settings with **GitHub Actions** as the source.

## Security

- Refresh tokens are kept **only in the OS credential store** (Windows Credential Manager / macOS Keychain / Linux Secret Service), service name `eve-wingman`, account `character:<id>`. They are never written to the repo or a plain file.
- The config folder (Windows: `%APPDATA%\eve-wingman`) holds only non-secret data: client ID, character name/ID list, radar settings, the weekly commitment, static name cache (`name-cache.json`).
- Access tokens are kept in memory only and refreshed automatically 60 s before expiry; if SSO issues a new refresh token, the one in the credential store is updated.
- Access tokens are verified against the SSO's JWKS keys (issuer, audience, client ID).
- The callback server listens on loopback only (127.0.0.1 / ::1); `state` and PKCE `S256` are verified.
- Only read scopes are requested (list above); there is no write access.

## ESI compliance

The code follows the <https://esi.evetech.net/meta/openapi.json> schema (OpenAPI 3.1, compatibility date `2020-01-01`) and the <https://developers.eveonline.com/docs/> documentation:

- Paths are unversioned (`/markets/{region_id}/orders`, `/characters/{id}/planets` ...), with `X-Compatibility-Date: 2020-01-01` on every request.
- Responses are cached in memory for their `Expires` / `Cache-Control` lifetime; after that a conditional request with `If-None-Match` is sent (a 304 costs fewer tokens).
- The legacy error limit (`X-ESI-Error-Limit-Remain/Reset`, 420) and the new sliding-window limit (`X-Ratelimit-*`, 429 + `Retry-After`) are tracked; requests slow down near the limit.
- Identical concurrent requests are merged; concurrency is capped at 8.
- For endpoints paginated with `X-Pages`, all pages are fetched and `Last-Modified` consistency is checked.
- type_id → name and name → type_id lookups are cached (memory + `name-cache.json` on disk).
- User-Agent: `eve-wingman/0.2.1`. CCP recommends contact information; set the `EVE_WINGMAN_USER_AGENT_CONTACT` environment variable to add it.

- Player structure names are resolved via `/universe/structures/{id}`. The token of the character that requested the data is tried first; if refused, the other logged-in characters with the `esi-universe.read_structures.v1` scope are tried in login order, and the first success is cached for everyone. Refusals (401/403/404) are cached per character+structure pair, so the same pair is not requested again and the error limit is not spent. If no character has access, `Structure #<id>` is returned. No system name is appended: the `/characters/{id}/orders`, `/industry/jobs` and `/assets` responses have no field giving the structure's system (orders only has `region_id`).

- `intel`, `radar_check` and `eve-wingman radar` also call the public zKillboard API (`https://zkillboard.com/api/`): one request at a time, at least 0.5 s apart, cached in memory for 5 minutes, with the same User-Agent. Killmails that zKillboard returns as a bare id + hash are fetched from ESI `/killmails/{id}/{hash}` (at most 100 per list).
- `industry` view `blueprint_cost` also calls EVE Ref reference data (`https://ref-data.everef.net/blueprints/{type_id}`), which serves the static blueprint materials ESI does not. Only blueprint type ids are sent, with the same User-Agent; at most 4 requests at a time, and each answer is cached in memory for the life of the process.

Note: PLEX trades only on the global PLEX market, which ESI exposes as region 19000001; prices and history for it come from there, with a `note` field saying so. PI data in ESI only updates when the colony is viewed in game (`last_update`).

## Tests

Fixture tests running on fake ESI responses (no network, login or credential store needed) and smoke tests against live ESI:

```powershell
npm run test:verbose
```

Fixture tests (`time`, `config`, `onboarding`, `pi`, `piSim`, `commitment`, `market`, `character`, `skillPlan`, `blueprints`, `blueprintCost`, `activity`, `income`, `standings`, `mail`, `notifications`, `killmails`, `lp`, `appraise`, `buyback`, `intel`, `notify`, `radar`, `dashboard`, `mcpTools`) and the live tests that need no login (Jita station ID, prices, market history, appraisal, LP store value, system threat and pilot intel (zKillboard), cache, MCP stdio end to end) always run. Live tests that need a login (skills, skill queue, wallet, wallet activity, income by source, orders, assets, industry, blueprints, jump clones, notifications, killmails) run on **every** logged-in character, one subtest per character, sequentially; the subtest is named after the character. A character without the relevant scope is skipped with the reason, and one character's failure does not stop the others. With no characters, these tests are skipped.

Summary output (subtests hidden):

```powershell
npm test
```

## Environment variables

| Variable | Meaning |
|---|---|
| `EVE_CLIENT_ID` | Overrides the client ID in the config |
| `EVE_CALLBACK_PORT` | Callback port (default 8642) |
| `EVE_WINGMAN_CONFIG_DIR` | Config folder (always takes priority; see "Config folder") |
| `EVE_WINGMAN_LEGACY_TOOLS` | Set to `1` to also list the tool names used before 0.2.0 (see "Tool names before 0.2.0"); goes away in the next release |
| `EVE_WINGMAN_USER_AGENT_CONTACT` | Contact information added to the User-Agent |
| `EVE_WINGMAN_TIMEZONE` | Time zone for `_local` fields, as an IANA name (default `Europe/Istanbul`; e.g. `UTC`, `Europe/Berlin`). If invalid, the default is used and a warning is written to stderr |

## Another computer

Tokens live only in the credential store of the computer where you logged in. On a new computer do the [Quick start](#quick-start) again; your EVE application and its Client ID stay the same, so `eve-wingman setup --client-id <CLIENT_ID>` and one login per character are enough.

## Development

```powershell
git clone https://github.com/AKuthan/eve-wingman.git
```

```powershell
cd eve-wingman
```

```powershell
npm install
```

`npm install` also builds (`npm run build`). Run the result with `node dist/cli.js <command>`, or point an MCP client at it with command `node` and the full path of `dist/cli.js` as the argument. `npm run pack:check` checks what `npm pack` would publish; `npm run mcpb` builds the Claude Desktop bundle for the operating system it runs on (the credential store add-on is a native module, so each system needs its own bundle).

## License

EVE Wingman's own code is licensed under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`); see [LICENSE](LICENSE). EVE Online names, data and other CCP materials are not covered by it and remain the property of CCP hf.
