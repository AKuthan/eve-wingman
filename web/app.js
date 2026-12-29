// EVE Wingman dashboard (plain ES module, no dependencies, no external requests).
//
// The page is read-only except for the login buttons: POST /api/login asks the local server to open
// EVE's sign-in page in the default browser; the page then polls GET /api/login/status. It never
// sees the sign-in URL or any EVE token. Login is off in sample mode.
//
// The Market prices panel sends the typed item list to GET /api/market, which only reads public prices.
//
// Data source: GET /api/summary (same origin). With `?sample` in the URL the page loads
// ./sample-summary.json instead. Sample mode time shift: every timestamp in the sample is
// relative to a fixed generated_at (2026-11-23T18:00:00Z). On load the app shifts all
// timestamp fields (UTC and their `_local` twins, keeping each twin's UTC offset) by
// (now - generated_at), rounded to whole minutes, so generated_at ≈ now and the
// countdowns look like they would on a fresh real response.
//
// The Radar tab can also change the radar's watch list (POST /api/radar/watch, saved in the local config
// file) and look a name up on zKillboard through GET /api/intel.
//
// Layout: a strip with one tile per character (always visible) above four tabs. The selected tab
// is in the URL hash ("#/characters"). Hidden tabs are rendered too, so their badges stay current.
//
// All data is inserted with textContent / text nodes only (never innerHTML).

// ---- UI strings. Add a language by adding a sibling object; keys it lacks fall back to English.
// The language is picked once at load (saved choice, else the browser's); changing it reloads the page.

const STRINGS = {
  en: {
    title: "EVE Wingman",
    sample_badge: "Sample data",
    refresh: "Refresh",
    refreshing: "Refreshing…",
    never_updated: "Not loaded yet",
    updated: (time, ago) => `Updated ${time} (${ago})`,
    just_now: "just now",
    ago: (dur) => `${dur} ago`,
    fetch_failed: (msg) => `Could not load data: ${msg}. Showing the last successful data, if any.`,
    http_error: (status) => `HTTP ${status}`,
    footer: (tz) => `Times shown in ${tz}. Data stays on this machine; refreshes every 5 minutes.`,
    footer_demo: (tz) => `Times shown in ${tz}. Sample data only.`,
    demo_notice: "This is a demo with made-up characters. It has no login and no real EVE data. EVE Wingman itself runs on your own computer. ",
    demo_link: "Source code and setup",
    demo_url: "https://github.com/AKuthan/eve-wingman",
    legal: 'EVE Wingman is an unofficial community tool and is not affiliated with CCP Games. © 2014 CCP hf. All rights reserved. "EVE", "EVE Online", "CCP", and all related logos and images are trademarks or registered trademarks of CCP hf.',

    login: "Log in character",
    login_again: "Log in again",
    login_reopen: "Reopen sign-in page",
    login_panel_title: "Missing permissions",
    login_panel_count: (n) => (n === 1 ? "1 character" : `${n} characters`),
    login_panel_note: "First add these scopes to your application on the EVE developer page, then log in again and pick the same character: ",
    login_dev_link: "developers.eveonline.com",
    login_dev_url: "https://developers.eveonline.com/applications",
    login_starting: "Starting the login…",
    welcome_title: "Welcome to EVE Wingman",
    welcome_text: "No character is logged in yet. Log one in to see its planets, skills, wallet and orders here. EVE's own sign-in page opens; EVE Wingman only reads, and the login stays on this computer.",
    welcome_more: "One login per character. For a character on another account, sign out of EVE in the browser first.",
    login_pending: "Waiting for EVE sign-in in your default browser. You have 5 minutes.",
    login_pending_for: (name) => `Pick ${name} on the EVE page.`,
    login_joined: "A login was already in progress; its sign-in page was opened again.",
    login_pending_hint: "To use another account, log out of EVE in that browser first.",
    login_success: (name) => `Logged in ${name}.`,
    login_mismatch: (got, wanted) => `You asked for ${wanted}, but EVE returned ${got}. ${got} was saved; ${wanted} was not changed.`,
    login_still_missing: (scopes) => `Still missing: ${scopes}. Add them to your application on the EVE developer page, then log in again.`,
    login_failed: (msg) => `Login failed: ${msg}`,
    login_errors: {
      timeout: "no answer from EVE within 5 minutes. If EVE showed an \"invalid scope\" error, add the missing scopes to your application on the EVE developer page and try again.",
      sso_refused: "EVE did not grant the login.",
      port_in_use: "the callback port is in use. Is \"eve-wingman login\" running in a terminal, or another dashboard?",
      no_client_id: "EVE Wingman is not set up yet. Run \"npx eve-wingman\" in a terminal for the guided setup, or ask your AI client to \"set up EVE Wingman\".",
      would_narrow: "this character is already logged in with more access than the pi profile asks for. Nothing was changed. Log it out first (\"eve-wingman logout <character>\") to reduce its access, or run \"eve-wingman setup --profile full\".",
      failed: "unexpected error. Run \"eve-wingman login\" in a terminal to see the details.",
    },
    login_pi_note: "EVE calls the permission \"manage planets\"; EVE Wingman only reads your colonies.",
    login_lost: "the dashboard was restarted while the login was in progress.",
    login_unreachable: "the dashboard server does not answer.",
    login_sample: "Sample data: logging in is turned off here.",

    unknown: "?",
    none: "–",

    tabs_label: "Dashboard sections",
    tab_pi: "PI",
    tab_characters: "Characters",
    tab_market: "Wallet & Trading",
    tab_radar: "Radar",
    tab_alerts: (n) => (n === 1 ? "1 needs attention" : `${n} need attention`),

    strip_label: "Characters: next extractor to end and what needs attention",
    tile_clear: "All clear",
    tile_no_extractor: "no extractor running",
    tile_no_planets: "no planets",
    tile_unknown: "PI not available",
    alert_expired: (n) => `${n} expired`,
    alert_soon: (n) => `${n} ending soon`,
    alert_stopped: (n) => `${n} stopped`,
    alert_full: (n) => `${n} nearly full`,
    alert_queue_empty: "Queue empty",
    alert_queue_paused: "Queue paused",
    alert_ready: (n) => (n === 1 ? "1 job ready" : `${n} jobs ready`),
    alert_permissions: "Permissions",
    alert_error: "Load error",

    pi_title: "Planets",
    pi_count: (n) => (n === 1 ? "1 planet" : `${n} planets`),
    pi_col_character: "Character",
    pi_col_planet: "Planet",
    pi_col_product: "Extractor",
    pi_col_ends: "Ends",
    pi_col_remaining: "Remaining",
    pi_col_storage: "Storage",
    pi_col_fill: "Fill",
    pi_col_viewed: "As of",
    pi_sort: "Sort",
    pi_sort_time: "Ends soonest",
    pi_sort_fill: "Fullest",
    pi_none: "No planets.",
    pi_unknown_product: "Unknown product",
    pi_stopped: "No program running",
    pi_factory: "No extractors (factory planet)",
    pi_errors_title: "Characters that could not be loaded",
    pi_extractors_error: (msg) => `Could not load the extractors: ${msg}`,
    pi_storage_error: (msg) => `Could not load the storage levels: ${msg}`,
    storage_empty: "Empty",
    pi_storage_note: "Storage contents are from the last time the colony was viewed in the game (\"As of\").",
    pi_forecast_note: "Fill levels are estimates for the time of the last update, simulated from the last time the colony was viewed in the game (\"As of\"). Hover one for its contents.",
    pi_forecast_error: (msg) => `Could not estimate the storage levels: ${msg}`,
    storage_full_in: (t) => `Full in ${t}`,
    storage_full: "Was full (goods lost)",
    storage_viewed_fill: (p) => `When viewed: ${p}`,

    skills_title: "Skill queues",
    skills_current: "Training",
    skills_current_ends: "Current skill ends",
    skills_queue_ends: "Queue ends",
    skills_queue_length: (n) => (n === 1 ? "1 skill" : `${n} skills`),
    skills_paused: "Paused",
    skills_empty: "Empty",
    skills_empty_text: "Skill queue is empty.",
    skills_paused_text: "Queue is paused (no finish dates).",
    skills_none: "No characters.",

    industry_title: "Industry jobs",
    industry_ready: "Ready",
    industry_ready_count: (n) => `${n} ready`,
    industry_none: "No active jobs.",
    industry_runs: (n) => (n === 1 ? "1 run" : `${n} runs`),
    industry_paused: "Paused",
    industry_probability: (p) => `${Math.round(p * 100)}% chance`,
    industry_no_chars: "No characters.",

    blueprints_title: "Blueprints",
    blueprints_none: "No blueprints.",
    blueprints_no_chars: "No characters.",
    blueprints_original: "BPO",
    blueprints_copy: "BPC",
    blueprints_totals: (o, c) => `${o} BPO · ${c} BPC`,
    blueprints_runs: (n) => (n === 1 ? "1 run" : `${n} runs`),
    blueprints_filter: "Filter by name",
    blueprints_no_match: "No blueprint matches the filter.",
    blueprints_truncated: (n) => `Only the first ${n} rows are shown; ask the industry tool (view blueprints) with a search for the rest.`,

    cost_title: "Blueprint profit",
    cost_basis_label: "Product sold",
    cost_basis_buy: "At once (buy orders)",
    cost_basis_sell: "By sell order",
    cost_loading: "Pricing every blueprint at Jita. The first run can take about a minute.",
    cost_refreshing: "Updating prices…",
    cost_none: "No blueprint that can be built.",
    cost_col_blueprint: "Blueprint",
    cost_col_materials: "Materials",
    cost_col_revenue: "Revenue",
    cost_col_profit: "Profit",
    cost_col_margin: "Margin",
    cost_per_run: "per run",
    cost_thin: "thin market",
    cost_thin_hint: "The best buy order is far below the lowest sell price, so the sell price may never be paid.",
    cost_missing: "no price",
    cost_count: (shown, total) => (shown < total ? `top ${shown} of ${total}` : `${total}`),
    cost_skipped: (n) => `${n} without manufacturing data left out.`,
    cost_note: "Materials at the lowest Jita 4-4 sell price with the blueprint's own ME; the product at Jita 4-4 after tax. BPC rows cover every run on hand, BPO rows one run. Job cost, facility tax and structure bonuses are not included.",

    wallet_title: "Wallet",
    wallet_total: "Total",
    wallet_isk: "ISK",
    wallet_none: "No characters.",

    clones_title: "Jump clones",
    clones_ready: "Jump ready",
    clones_next_jump: "Next jump",
    clones_home: "Home",
    clones_implants: "Active implants",
    clones_no_implants: "None",
    clones_implants_unknown: "Not available (log in again)",
    clones_list: (n) => (n === 1 ? "1 jump clone" : `${n} jump clones`),
    clones_none: "No jump clones.",
    clones_implant_count: (n) => (n === 0 ? "no implants" : n === 1 ? "1 implant" : `${n} implants`),
    clones_ready_count: (n) => `${n} ready`,
    clones_no_chars: "No characters.",
    mining_title: "Mining (30 days)",
    mining_no_chars: "No characters.",
    mining_none: "Nothing mined in the last 30 days.",
    mining_units: (n) => `${n} units`,
    mining_value: "Jita sell value",
    mining_buy_value: "Jita buy value",
    mining_days: "Days mined",
    mining_last: "Last mined",
    mining_ores: "Ores",
    mining_recent: "Recent days",
    mining_unpriced: (names) => `No Jita price for: ${names}`,
    mining_total: (isk) => `${isk} ISK`,

    trading_title: "Trading",
    trading_days: (n) => `last ${n} days`,
    trading_sales: "Sales",
    trading_purchases: "Purchases",
    trading_fees: "Fees & taxes",
    trading_net: "Wallet net",
    trading_net_hint: "All ISK in minus all ISK out, excluding transfers between your own characters.",
    trading_top_sold: "Top sold items",
    trading_col_item: "Item",
    trading_col_qty: "Qty",
    trading_col_isk: "ISK",
    trading_col_avg: "Avg price",
    trading_per_char: "Per character",
    trading_col_char: "Character",
    trading_col_tx: "Trades",
    trading_none: "No market sales in this period.",

    income_title: "Income by source",
    income_in: "Income",
    income_out: "Expenses",
    income_net: "Net",
    income_isk_hour: "Bounty ISK / hour",
    income_isk_hour_hint: "Estimate from bounty payout times (one payout about every 20 minutes), not from time actually played.",
    income_col_source: "Source",
    income_groups: { bounties: "Bounties", missions: "Missions", market: "Market", contracts: "Contracts", planetary: "Planetary", industry: "Industry", insurance: "Insurance", own_transfers: "Between own characters (not counted)", other: "Other" },
    income_none: "No wallet journal entries in this period.",
    income_bounty_line: (ticks, sessions, hours) => `${ticks} bounty payouts in ${sessions} sessions (about ${hours} h)`,
    income_best_tick: (isk, system) => `best payout ${isk} ISK${system ? ` in ${system}` : ""}`,
    income_systems: (list) => `systems: ${list}`,

    market_title: "Market prices",
    market_input_label: "Items to price",
    market_placeholder: "Item name, or a pasted list (one item per line)",
    market_lookup: "Look up",
    market_hint: "Type an item name or paste a list (inventory copy, \"Name x10\", EFT fit), then press Enter. Shift+Enter starts a new line.",
    market_loading: "Reading the order books of the five trade hubs…",
    market_sample: "Sample data: every search shows the same made-up result.",
    market_too_many: (n) => `At most ${n} lines per search.`,
    market_side_label: "Prices",
    market_side_sell: "To buy (lowest sell)",
    market_side_buy: "To sell (highest buy)",
    market_col_item: "Item",
    market_col_qty: "Qty",
    market_hubs: { jita: "Jita", amarr: "Amarr", dodixie: "Dodixie", rens: "Rens", hek: "Hek" },
    market_total: "Total",
    market_incomplete: (items) => `Not included (no orders, or not enough): ${items}`,
    market_no_items: "No item on the list was found.",
    market_unresolved: (lines) => `Not found: ${lines}`,
    market_failed: (item, msg) => `${item}: ${msg}`,
    market_count: (n) => (n === 1 ? "1 item" : `${n} items`),
    market_history_title: (days) => `Last ${days} days in The Forge`,
    market_history_error: (msg) => `Could not load the price history: ${msg}`,
    market_col_average: "Average",
    market_col_range: "Low – high",
    market_col_volume: "Daily volume",
    market_col_change: "Change",
    market_col_now: "Jita now vs average",
    market_change_hint: "Last daily average against the first one in the period.",
    market_now_hint: "The Jita 4-4 price shown above against the period's average price.",
    market_no_trades: "no trades",
    market_note: "Unit prices at each hub's main station; the best one in each row is highlighted. Totals cover the whole quantity and, when selling, walk down the buy orders. PLEX is priced on its global market. The history covers the whole The Forge region.",

    contracts_title: "Contracts",
    contracts_days: (n) => `open + last ${n} days`,
    contracts_none: "No contracts in this period.",
    contracts_issued_open: "Waiting for the buyer",
    contracts_issued_finished: "Paid to you",
    contracts_received_open: "Waiting for you",
    contracts_received_finished: "Paid by you",
    contracts_count: (n) => (n === 1 ? "1 contract" : `${n} contracts`),
    contracts_stats_hint: "Item exchange contracts only; each contract once.",
    contracts_col_contract: "Contract",
    contracts_col_with: "With",
    contracts_col_status: "Status",
    contracts_col_price: "Price",
    contracts_col_percent: "% of Jita buy",
    contracts_percent_hint: "Contract price against the items' value at today's highest Jita 4-4 buy orders.",
    contracts_col_when: "Ends / done",
    contracts_state: { open: "Waiting", finished: "Done", failed: "Failed" },
    contracts_expired: "Expired",
    contracts_types: { item_exchange: "Item exchange", courier: "Courier", auction: "Auction", loan: "Loan", unknown: "Contract" },
    contracts_more: (n) => ` +${n} more`,
    contracts_reward: "reward",
    contracts_truncated: "Only the first rows are shown; ask the contracts tool for the rest.",
    radar_title: "Kill radar",
    radar_loading: "Reading the chat logs and asking zKillboard…",
    radar_refreshing: "Updating…",
    radar_window: (min) => `last ${min} min`,
    radar_positions: "Your characters",
    radar_no_positions: "No character seen in the chat logs in the last 12 hours.",
    radar_unknown_system: "unknown system",
    radar_in_since: (age) => `for ${age}`,
    radar_watching: "Watching",
    radar_watching_none: "Nobody is on the watch list. Add a name below.",
    radar_reach: (jumps, local) => `within ${jumps} jumps${local ? "; any kill in your own system" : ""}`,
    radar_kills: "Kills near you",
    radar_no_kills: "No kills near your characters in this period.",
    radar_col_when: "When",
    radar_col_where: "System",
    radar_col_distance: "Distance",
    radar_col_by: "By",
    radar_col_victim: "Victim",
    radar_col_value: "Value",
    radar_ago: (age) => `${age} ago`,
    radar_same_system: "same system",
    radar_jumps: (n) => (n === 1 ? "1 jump" : `${n} jumps`),
    radar_priority: "Watched pilot",
    radar_watched: "Watched",
    radar_pod: "pod",
    radar_attackers: (n) => (n === 1 ? "1 attacker" : `${n} attackers`),
    radar_open_kill: "Open on zKillboard",
    radar_note: "Positions come from the game's Local chat logs on this PC. zKillboard receives a kill some minutes after it happens, so this shows where hostiles were just active, not who is in local now.",
    alert_radar: (n) => (n === 1 ? "1 kill nearby" : `${n} kills nearby`),
    alert_radar_priority: "Watched pilot nearby",
    alert_notifications: (n) => (n === 1 ? "1 notification" : `${n} notifications`),
    alert_losses: (n) => (n === 1 ? "1 loss today" : `${n} losses today`),
    notif_title: "Notifications",
    notif_count: (n) => (n === 1 ? "1 needs attention" : `${n} need attention`),
    notif_window: (days) => `last ${days} days`,
    notif_none: "Nothing needs attention.",
    notif_other: (n) => (n === 1 ? "1 other notification" : `${n} other notifications`),
    notif_ago: (age) => `${age} ago`,
    notif_by: "By",
    notif_war: (by, against) => `${by} → ${against}`,
    notif_health: (s, a, h) => `Shield ${s} · Armor ${a} · Hull ${h}`,
    notif_shield: (s) => `Shield ${s}`,
    notif_timer: { reinforce_exit_time: "Reinforcement ends", timer_end_time: "Timer ends", ready_time: "Ready", auto_time: "Fractures by itself", start_time: "Starts", decloak_time: "Nodes appear" },
    notif_passed: "passed",
    notif_category: { structure: "Structure", war: "War", customs_office: "Customs office", corporation: "Corporation", sovereignty: "Sovereignty", moon: "Moon mining", other: "Other" },
    notif_titles: {},
    notif_note: "Read from the game every 10 minutes at most. Text in quotes was written by another player.",
    losses_title: "Recent losses",
    losses_none: "No losses.",
    losses_window: (days) => `last ${days} days`,
    losses_total: (isk) => `${isk} ISK lost`,
    losses_final_blow: "Final blow",
    losses_attackers: (n) => (n === 1 ? "1 attacker" : `${n} attackers`),
    losses_value: "Estimated value",
    losses_hull: "Hull",
    losses_dropped: "Dropped",
    losses_unpriced: "No Jita price",
    losses_slot: { high: "High slots", mid: "Mid slots", low: "Low slots", rig: "Rigs", subsystem: "Subsystems", drones: "Drones", implants: "Implants", cargo: "Cargo" },
    losses_dropped_qty: (n) => `${n} dropped`,
    losses_note: "Value at current Jita sell prices, not at the time of the loss. Open a loss to see what was fitted.",
    alert_contracts: (n) => (n === 1 ? "1 contract to accept" : `${n} contracts to accept`),

    lang_label: "Language",

    orders_title: "Market orders",
    orders_none: "No open orders.",
    orders_count: (n) => (n === 1 ? "1 order" : `${n} orders`),
    orders_sell_value: "Sell orders",
    orders_buy_escrow: "Buy orders (escrow)",
    orders_outbid: "Outbid",
    orders_outbid_hint: "Orders that a competing order at the same station or structure beats on price.",
    orders_col_item: "Item",
    orders_col_side: "Side",
    orders_col_price: "Price",
    orders_col_left: "Left",
    orders_col_status: "Order book",
    orders_col_expires: "Expires in",
    orders_side: { sell: "Sell", buy: "Buy" },
    orders_best: "Best price",
    orders_outbid_by: (price) => `Outbid: ${price}`,
    orders_ahead: (n) => (n === 1 ? "1 order ahead" : `${n} orders ahead`),
    orders_outbid_detail: (diff, percent, volume) => `Beaten by ${diff} (${percent}%); ${volume} units ahead`,
    orders_unavailable: "No comparison",
    orders_unavailable_hint: "This structure's market is not public, so competing orders cannot be read.",
    orders_corp: "corp",
    orders_note: "Each order is compared with the public orders for the same item at the same station or structure; an equal price does not count as outbid. Buy orders also compete with region-wide orders and wider orders in the same system. PLEX orders are compared with the global PLEX market.",
    alert_orders: (n) => (n === 1 ? "1 order outbid" : `${n} orders outbid`),

    commit_title: "Weekly commitment",
    commit_week_left: (t) => `Week ends in ${t}`,
    commit_week_over: "The week is over",
    commit_to: (name) => `to ${name}`,
    commit_counted: (names) => `counted: ${names}`,
    commit_excluded: (names) => `left out: ${names}`,
    commit_col_item: "Item",
    commit_col_target: "Promised",
    commit_col_delivered: "Contracted",
    commit_col_hangar: "Hangars",
    commit_col_planets: "On planets",
    commit_col_progress: "On hand",
    commit_col_projected: "By week end",
    commit_col_status: "Status",
    commit_open: (n) => `${n} still open`,
    commit_planets_end: (n) => `${n} at week end`,
    commit_missing: (n) => `${n} short`,
    commit_status: { delivered: "Delivered", contracted: "In contract", ready: "Ready to contract", on_planets: "Haul from planets", on_track: "On track", short: "Short", unknown_item: "Unknown item" },
    commit_done: (done, total) => `${done} of ${total} covered`,
    commit_not_counted: (what, names) => `${what} not counted for ${names}: the login lacks the permission.`,
    commit_source: { planets: "Planets", hangar: "Hangars", contracts: "Contracts", items: "Items" },
    commit_note: "Contracted: item exchange contracts issued this week (Monday to Sunday); finished ones are delivered. \"On planets\" is simulated from the last time each colony was viewed in the game. The week-end figure assumes nothing is touched until then: extractors that end earlier are not restarted.",

    radar_watch_add: "Add",
    radar_watch_placeholder: "Exact name of a pilot, corporation or alliance",
    radar_watch_input: "Name to watch",
    radar_watch_remove: (name) => `Stop watching ${name}`,
    radar_watch_sample: "Sample data: the watch list cannot be changed here.",

    intel_title: "Intel lookup",
    intel_input: "Name to look up",
    intel_placeholder: "Exact name: pilot, corporation, alliance or solar system",
    intel_entity: "Pilot / corp / alliance",
    intel_system: "System",
    intel_hint: "Type an exact name, then choose what it is. Enter looks up a pilot, corporation or alliance.",
    intel_loading: "Asking zKillboard…",
    intel_sample: "Sample data: every lookup shows the same made-up result.",
    intel_open_zkb: "Open on zKillboard",
    intel_watch: "Add to watch list",
    intel_watched: "On the watch list",
    intel_kind: { character: "Pilot", corporation: "Corporation", alliance: "Alliance" },
    intel_members: (n) => `${n} members`,
    intel_sec_status: (s) => `security status ${s}`,
    intel_destroyed: "Ships destroyed",
    intel_lost: "Ships lost",
    intel_isk_destroyed: "ISK destroyed",
    intel_isk_lost: "ISK lost",
    intel_solo: "Solo kills",
    intel_danger: "Danger ratio",
    intel_active_in: "Active in",
    intel_ships_used: "Ships flown",
    intel_flies_with: "Flies with",
    intel_victims: "Kills most",
    intel_killed_by: "Killed by",
    intel_ships_lost: "Ships lost",
    intel_recent: "Latest kills",
    intel_no_kills: "No kills on zKillboard.",
    intel_col_when: "When",
    intel_col_where: "System",
    intel_col_victim: "Victim",
    intel_col_ship: "Flying",
    intel_col_by: "By",
    intel_col_pilots: "Pilots",
    intel_col_value: "Value",
    intel_last_hour: "Last hour",
    intel_ship_kills: "Ship kills",
    intel_pod_kills: "Pod kills",
    intel_npc_kills: "NPC kills",
    intel_jumps: "Jumps",
    intel_player_kills: "Player kills",
    intel_24h: "24 hours",
    intel_7d: "7 days",
    intel_30d: "30 days",
    intel_gates: "Gates to",
    intel_dead_end: "Dead end",
    intel_top_attackers: "Who kills here (30 days)",
    intel_victim_ships: "What dies here (30 days)",
    intel_npc: "NPC",
    intel_internal: "Internal",
    intel_band: { high: "High sec", low: "Low sec", null: "Null sec" },
    intel_note: "From the latest kills and losses on zKillboard; totals are all-time. Click a system or a group to look it up.",

    expired: "Expired",
    less_than_minute: "< 1 m",
    dur_d: "d",
    dur_h: "h",
    dur_m: "m",
    section_error: (msg) => `Could not load this section: ${msg}`,
    render_error: (msg) => `Could not display this section: ${msg}`,
    weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  },
  tr: {
    title: "EVE Wingman",
    sample_badge: "Örnek veri",
    refresh: "Yenile",
    refreshing: "Yenileniyor…",
    never_updated: "Henüz yüklenmedi",
    updated: (time, ago) => `Güncellendi: ${time} (${ago})`,
    just_now: "az önce",
    ago: (dur) => `${dur} önce`,
    fetch_failed: (msg) => `Veri yüklenemedi: ${msg}. Varsa son başarılı veri gösteriliyor.`,
    http_error: (status) => `HTTP ${status}`,
    footer: (tz) => `Saatler ${tz} dilimine göre. Veri bu bilgisayarda kalır; 5 dakikada bir yenilenir.`,
    footer_demo: (tz) => `Saatler ${tz} dilimine göre. Yalnızca örnek veri.`,
    demo_notice: "Bu, uydurma karakterlerle hazırlanmış bir demodur. Giriş yoktur, gerçek EVE verisi içermez. EVE Wingman'in kendisi sizin bilgisayarınızda çalışır. ",
    demo_link: "Kaynak kod ve kurulum",
    legal: "EVE Wingman resmi olmayan bir topluluk aracıdır ve CCP Games ile bağlantılı değildir. © 2014 CCP hf. Tüm hakları saklıdır. \"EVE\", \"EVE Online\", \"CCP\" ve ilgili tüm logo ve görseller CCP hf.'nin ticari markaları veya tescilli ticari markalarıdır.",

    login: "Karakter girişi yap",
    login_again: "Yeniden giriş yap",
    login_reopen: "Giriş sayfasını yeniden aç",
    login_panel_title: "Eksik izinler",
    login_panel_count: (n) => `${n} karakter`,
    login_panel_note: "Önce bu scope'ları EVE geliştirici sayfasındaki uygulamanıza ekleyin, sonra yeniden giriş yapıp aynı karakteri seçin: ",
    login_starting: "Giriş başlatılıyor…",
    welcome_title: "EVE Wingman'e hoş geldiniz",
    welcome_text: "Henüz giriş yapmış karakter yok. Gezegenlerini, yeteneklerini, cüzdanını ve emirlerini burada görmek için bir karakterle giriş yapın. EVE'in kendi giriş sayfası açılır; EVE Wingman yalnızca okur ve giriş bu bilgisayarda kalır.",
    welcome_more: "Her karakter için bir giriş. Başka hesaptaki bir karakter için önce tarayıcıda EVE'den çıkış yapın.",
    login_pending: "Varsayılan tarayıcınızda EVE girişi bekleniyor. 5 dakikanız var.",
    login_pending_for: (name) => `EVE sayfasında ${name} karakterini seçin.`,
    login_joined: "Zaten süren bir giriş vardı; giriş sayfası yeniden açıldı.",
    login_pending_hint: "Başka bir hesap kullanmak için önce o tarayıcıda EVE oturumunu kapatın.",
    login_success: (name) => `${name} giriş yaptı.`,
    login_mismatch: (got, wanted) => `${wanted} istendi ama EVE ${got} karakterini döndürdü. ${got} kaydedildi; ${wanted} değişmedi.`,
    login_still_missing: (scopes) => `Hâlâ eksik: ${scopes}. Bunları EVE geliştirici sayfasındaki uygulamanıza ekleyip yeniden giriş yapın.`,
    login_failed: (msg) => `Giriş başarısız: ${msg}`,
    login_errors: {
      timeout: "EVE 5 dakika içinde yanıt vermedi. EVE \"invalid scope\" hatası gösterdiyse eksik scope'ları geliştirici sayfasındaki uygulamanıza ekleyip yeniden deneyin.",
      sso_refused: "EVE girişe izin vermedi.",
      port_in_use: "geri dönüş portu kullanımda. Bir terminalde \"eve-wingman login\" ya da başka bir dashboard mı çalışıyor?",
      no_client_id: "EVE Wingman henüz kurulmamış. Rehberli kurulum için bir terminalde \"npx eve-wingman\" çalıştırın ya da yapay zekâ istemcinize \"EVE Wingman'i kur\" deyin.",
      would_narrow: "bu karakter, pi profilinin istediğinden daha geniş erişimle zaten giriş yapmış. Hiçbir şey değiştirilmedi. Erişimini daraltmak için önce çıkış yaptırın (\"eve-wingman logout <karakter>\") ya da \"eve-wingman setup --profile full\" çalıştırın.",
      failed: "beklenmeyen hata. Ayrıntı için bir terminalde \"eve-wingman login\" çalıştırın.",
    },
    login_pi_note: "EVE bu izne \"manage planets\" diyor; EVE Wingman kolonilerinizi yalnızca okur.",
    login_lost: "giriş sürerken dashboard yeniden başlatıldı.",
    login_unreachable: "dashboard sunucusu yanıt vermiyor.",
    login_sample: "Örnek veri: burada giriş kapalı.",

    tabs_label: "Dashboard bölümleri",
    tab_pi: "PI",
    tab_characters: "Karakterler",
    tab_market: "Cüzdan ve Ticaret",
    tab_radar: "Radar",
    tab_alerts: (n) => `${n} konu ilgi bekliyor`,

    strip_label: "Karakterler: ilk bitecek extractor ve ilgi bekleyenler",
    tile_clear: "Her şey yolunda",
    tile_no_extractor: "çalışan extractor yok",
    tile_no_planets: "gezegen yok",
    tile_unknown: "PI verisi yok",
    alert_expired: (n) => `${n} bitmiş`,
    alert_soon: (n) => `${n} bitmek üzere`,
    alert_stopped: (n) => `${n} durmuş`,
    alert_full: (n) => `${n} dolmak üzere`,
    alert_queue_empty: "Kuyruk boş",
    alert_queue_paused: "Kuyruk duraklatılmış",
    alert_ready: (n) => `${n} iş hazır`,
    alert_permissions: "İzinler",
    alert_error: "Yükleme hatası",

    pi_title: "Gezegenler",
    pi_count: (n) => `${n} gezegen`,
    pi_col_character: "Karakter",
    pi_col_planet: "Gezegen",
    pi_col_product: "Extractor",
    pi_col_ends: "Bitiş",
    pi_col_remaining: "Kalan",
    pi_col_storage: "Depo",
    pi_col_fill: "Doluluk",
    pi_col_viewed: "Veri yaşı",
    pi_sort: "Sırala",
    pi_sort_time: "En erken biten",
    pi_sort_fill: "En dolu",
    pi_none: "Gezegen yok.",
    pi_unknown_product: "Bilinmeyen ürün",
    pi_stopped: "Çalışan program yok",
    pi_factory: "Extractor yok (fabrika gezegeni)",
    pi_errors_title: "Yüklenemeyen karakterler",
    pi_extractors_error: (msg) => `Extractor'lar yüklenemedi: ${msg}`,
    pi_storage_error: (msg) => `Depo doluluğu yüklenemedi: ${msg}`,
    storage_empty: "Boş",
    pi_storage_note: "Depo içerikleri, koloninin oyunda son görüntülendiği ana aittir (\"Veri yaşı\").",
    pi_forecast_note: "Doluluk oranları son güncelleme anı için tahmindir; koloninin oyunda son görüntülendiği andan (\"Veri yaşı\") ileri doğru simüle edilir. İçeriği görmek için üzerine gelin.",
    pi_forecast_error: (msg) => `Depo doluluğu tahmin edilemedi: ${msg}`,
    storage_full_in: (t) => `${t} sonra dolar`,
    storage_full: "Dolmuştu (ürün kaybı)",
    storage_viewed_fill: (p) => `Görüntülendiğinde: ${p}`,

    skills_title: "Skill kuyrukları",
    skills_current: "Eğitilen",
    skills_current_ends: "Şimdiki skill biter",
    skills_queue_ends: "Kuyruk biter",
    skills_queue_length: (n) => `${n} skill`,
    skills_paused: "Duraklatılmış",
    skills_empty: "Boş",
    skills_empty_text: "Skill kuyruğu boş.",
    skills_paused_text: "Kuyruk duraklatılmış (bitiş tarihi yok).",
    skills_none: "Karakter yok.",

    industry_title: "Endüstri işleri",
    industry_ready: "Hazır",
    industry_ready_count: (n) => `${n} hazır`,
    industry_none: "Aktif iş yok.",
    industry_runs: (n) => `${n} run`,
    industry_paused: "Duraklatılmış",
    industry_probability: (p) => `%${Math.round(p * 100)} şans`,
    industry_no_chars: "Karakter yok.",

    blueprints_title: "Blueprint'ler",
    blueprints_none: "Blueprint yok.",
    blueprints_no_chars: "Karakter yok.",
    blueprints_runs: (n) => `${n} run`,
    blueprints_filter: "Ada göre filtrele",
    blueprints_no_match: "Filtreye uyan blueprint yok.",
    blueprints_truncated: (n) => `Yalnızca ilk ${n} satır gösteriliyor; gerisi için industry aracına (view blueprints) arama ile sorun.`,

    cost_title: "Blueprint kârı",
    cost_basis_label: "Ürünün satışı",
    cost_basis_buy: "Hemen (alış emirlerine)",
    cost_basis_sell: "Satış emriyle",
    cost_loading: "Tüm blueprint'ler Jita fiyatlarıyla hesaplanıyor. İlk çalıştırma bir dakika kadar sürebilir.",
    cost_refreshing: "Fiyatlar güncelleniyor…",
    cost_none: "Üretilebilecek blueprint yok.",
    cost_col_blueprint: "Blueprint",
    cost_col_materials: "Malzeme",
    cost_col_revenue: "Gelir",
    cost_col_profit: "Kâr",
    cost_col_margin: "Marj",
    cost_per_run: "run başına",
    cost_thin: "sığ pazar",
    cost_thin_hint: "En iyi alış emri en düşük satış fiyatının çok altında; satış fiyatı hiç ödenmeyebilir.",
    cost_missing: "fiyat yok",
    cost_count: (shown, total) => (shown < total ? `${total} içinden ilk ${shown}` : `${total}`),
    cost_skipped: (n) => `Üretim verisi olmayan ${n} blueprint dışarıda bırakıldı.`,
    cost_note: "Malzemeler, blueprint'in kendi ME'siyle en düşük Jita 4-4 satış fiyatından; ürün vergi sonrası Jita 4-4 fiyatından. BPC satırları eldeki tüm run'ları, BPO satırları tek run'ı kapsar. İş maliyeti, tesis vergisi ve yapı bonusları dahil değildir.",

    wallet_title: "Cüzdan",
    wallet_total: "Toplam",
    wallet_none: "Karakter yok.",

    clones_title: "Jump clone'lar",
    clones_ready: "Jump hazır",
    clones_next_jump: "Sonraki jump",
    clones_home: "Ev",
    clones_implants: "Takılı implantlar",
    clones_no_implants: "Yok",
    clones_implants_unknown: "Bilinmiyor (yeniden giriş yapın)",
    clones_list: (n) => `${n} jump clone`,
    clones_none: "Jump clone yok.",
    clones_implant_count: (n) => (n === 0 ? "implant yok" : `${n} implant`),
    clones_ready_count: (n) => `${n} hazır`,
    clones_no_chars: "Karakter yok.",
    mining_title: "Madencilik (30 gün)",
    mining_no_chars: "Karakter yok.",
    mining_none: "Son 30 günde maden kazılmamış.",
    mining_units: (n) => `${n} birim`,
    mining_value: "Jita satış değeri",
    mining_buy_value: "Jita alış değeri",
    mining_days: "Kazılan gün",
    mining_last: "Son kazı",
    mining_ores: "Cevherler",
    mining_recent: "Son günler",
    mining_unpriced: (names) => `Jita fiyatı yok: ${names}`,
    mining_total: (isk) => `${isk} ISK`,

    trading_title: "Ticaret",
    trading_days: (n) => `son ${n} gün`,
    trading_sales: "Satışlar",
    trading_purchases: "Alımlar",
    trading_fees: "Komisyon ve vergi",
    trading_net: "Cüzdan neti",
    trading_net_hint: "Giren tüm ISK eksi çıkan tüm ISK; kendi karakterleriniz arasındaki transferler hariç.",
    trading_top_sold: "En çok satılanlar",
    trading_col_item: "Ürün",
    trading_col_qty: "Adet",
    trading_col_avg: "Ort. fiyat",
    trading_per_char: "Karakter bazında",
    trading_col_char: "Karakter",
    trading_col_tx: "İşlem",
    trading_none: "Bu dönemde pazar satışı yok.",

    income_title: "Kaynağa göre gelir",
    income_in: "Gelir",
    income_out: "Gider",
    income_net: "Net",
    income_isk_hour: "Bounty ISK / saat",
    income_isk_hour_hint: "Bounty ödeme saatlerinden tahmin (yaklaşık 20 dakikada bir ödeme); gerçekten oynanan süre değil.",
    income_col_source: "Kaynak",
    income_groups: { bounties: "Bounty", missions: "Görevler", market: "Pazar", contracts: "Kontratlar", planetary: "Gezegen (PI)", industry: "Endüstri", insurance: "Sigorta", own_transfers: "Kendi karakterler arası (sayılmaz)", other: "Diğer" },
    income_none: "Bu dönemde cüzdan kaydı yok.",
    income_bounty_line: (ticks, sessions, hours) => `${sessions} oturumda ${ticks} bounty ödemesi (yaklaşık ${hours} saat)`,
    income_best_tick: (isk, system) => `en iyi ödeme ${isk} ISK${system ? ` (${system})` : ""}`,
    income_systems: (list) => `sistemler: ${list}`,

    market_title: "Pazar fiyatları",
    market_input_label: "Fiyatı sorulacak ürünler",
    market_placeholder: "Ürün adı ya da yapıştırılmış liste (satır başına bir ürün)",
    market_lookup: "Sorgula",
    market_hint: "Bir ürün adı yazın ya da liste yapıştırın (envanter kopyası, \"Ad x10\", EFT fit), sonra Enter'a basın. Shift+Enter yeni satır açar.",
    market_loading: "Beş ticaret merkezinin emir defterleri okunuyor…",
    market_sample: "Örnek veri: her arama aynı uydurma sonucu gösterir.",
    market_too_many: (n) => `Arama başına en fazla ${n} satır.`,
    market_side_label: "Fiyatlar",
    market_side_sell: "Almak için (en düşük satış)",
    market_side_buy: "Satmak için (en yüksek alış)",
    market_col_item: "Ürün",
    market_col_qty: "Adet",
    market_total: "Toplam",
    market_incomplete: (items) => `Dahil değil (emir yok ya da yetersiz): ${items}`,
    market_no_items: "Listedeki hiçbir ürün bulunamadı.",
    market_unresolved: (lines) => `Bulunamadı: ${lines}`,
    market_count: (n) => `${n} ürün`,
    market_history_title: (days) => `The Forge'da son ${days} gün`,
    market_history_error: (msg) => `Fiyat geçmişi yüklenemedi: ${msg}`,
    market_col_average: "Ortalama",
    market_col_range: "En düşük – en yüksek",
    market_col_volume: "Günlük hacim",
    market_col_change: "Değişim",
    market_col_now: "Jita şimdi / ortalama",
    market_change_hint: "Dönemin son günlük ortalaması, ilk günlük ortalamasına göre.",
    market_now_hint: "Yukarıdaki Jita 4-4 fiyatı, dönemin ortalama fiyatına göre.",
    market_no_trades: "işlem yok",
    market_note: "Her merkezin ana istasyonundaki birim fiyatlar; her satırın en iyisi vurgulanır. Toplamlar tüm miktarı kapsar ve satarken alış emirlerini sırayla tüketir. PLEX kendi küresel pazarında fiyatlanır. Geçmiş, tüm The Forge bölgesini kapsar.",

    contracts_title: "Kontratlar",
    contracts_days: (n) => `açık + son ${n} gün`,
    contracts_none: "Bu dönemde kontrat yok.",
    contracts_issued_open: "Alıcı bekleniyor",
    contracts_issued_finished: "Size ödenen",
    contracts_received_open: "Sizi bekleyen",
    contracts_received_finished: "Sizin ödediğiniz",
    contracts_count: (n) => `${n} kontrat`,
    contracts_stats_hint: "Yalnızca item exchange kontratları; her kontrat bir kez.",
    contracts_col_contract: "Kontrat",
    contracts_col_with: "Karşı taraf",
    contracts_col_status: "Durum",
    contracts_col_price: "Fiyat",
    contracts_col_percent: "Jita alışın %'si",
    contracts_percent_hint: "Kontrat fiyatının, ürünlerin bugünkü en yüksek Jita 4-4 alış emirlerindeki değerine oranı.",
    contracts_col_when: "Bitiş / tamamlanma",
    contracts_state: { open: "Bekliyor", finished: "Tamam", failed: "Başarısız" },
    contracts_expired: "Süresi doldu",
    contracts_types: { item_exchange: "Item exchange", courier: "Kurye", auction: "Açık artırma", loan: "Borç", unknown: "Kontrat" },
    contracts_more: (n) => ` +${n} tane daha`,
    contracts_reward: "ödül",
    contracts_truncated: "Yalnızca ilk satırlar gösteriliyor; gerisi için contracts aracına sorun.",

    radar_title: "Kill radarı",
    radar_loading: "Sohbet log'ları okunuyor, zKillboard'a soruluyor…",
    radar_refreshing: "Güncelleniyor…",
    radar_window: (min) => `son ${min} dk`,
    radar_positions: "Karakterleriniz",
    radar_no_positions: "Son 12 saatte sohbet log'larında hiçbir karakter görülmedi.",
    radar_unknown_system: "bilinmeyen sistem",
    radar_in_since: (age) => `${age} önce girdi`,
    radar_watching: "İzlenenler",
    radar_watching_none: "İzleme listesi boş. Aşağıdan bir isim ekleyin.",
    radar_reach: (jumps, local) => `${jumps} jump içinde${local ? "; kendi sisteminizdeki her kill" : ""}`,
    radar_kills: "Yakınınızdaki kill'ler",
    radar_no_kills: "Bu dönemde karakterlerinizin yakınında kill yok.",
    radar_col_when: "Zaman",
    radar_col_where: "Sistem",
    radar_col_distance: "Uzaklık",
    radar_col_by: "Kim",
    radar_col_victim: "Kurban",
    radar_col_value: "Değer",
    radar_ago: (age) => `${age} önce`,
    radar_same_system: "aynı sistem",
    radar_jumps: (n) => `${n} jump`,
    radar_priority: "İzlenen pilot",
    radar_watched: "İzlenen",
    radar_pod: "pod",
    radar_attackers: (n) => `${n} saldırgan`,
    radar_open_kill: "zKillboard'da aç",
    radar_note: "Konumlar bu bilgisayardaki oyunun Local sohbet log'larından gelir. zKillboard bir kill'i olaydan birkaç dakika sonra alır; yani burası düşmanların az önce nerede aktif olduğunu gösterir, şu an local'de kim olduğunu değil.",
    alert_radar: (n) => `yakında ${n} kill`,
    alert_radar_priority: "İzlenen pilot yakında",
    alert_notifications: (n) => `${n} bildirim`,
    alert_losses: (n) => `bugün ${n} kayıp`,
    notif_title: "Bildirimler",
    notif_count: (n) => `${n} dikkat istiyor`,
    notif_window: (days) => `son ${days} gün`,
    notif_none: "Dikkat isteyen bir şey yok.",
    notif_other: (n) => `${n} diğer bildirim`,
    notif_ago: (age) => `${age} önce`,
    notif_by: "Kim",
    notif_war: (by, against) => `${by} → ${against}`,
    notif_health: (s, a, h) => `Kalkan ${s} · Zırh ${a} · Gövde ${h}`,
    notif_shield: (s) => `Kalkan ${s}`,
    notif_timer: { reinforce_exit_time: "Reinforce bitişi", timer_end_time: "Sayaç bitişi", ready_time: "Hazır", auto_time: "Kendiliğinden kırılır", start_time: "Başlangıç", decloak_time: "Node'lar çıkar" },
    notif_passed: "geçti",
    notif_category: { structure: "Yapı", war: "Savaş", customs_office: "Gümrük ofisi", corporation: "Şirket", sovereignty: "Sov", moon: "Ay madenciliği", other: "Diğer" },
    notif_titles: {
      StructureUnderAttack: "Yapı saldırı altında",
      StructureLostShields: "Yapı kalkanını kaybetti (reinforced)",
      StructureLostArmor: "Yapı zırhını kaybetti (reinforced)",
      StructureDestroyed: "Yapı yok edildi",
      StructureFuelAlert: "Yapının yakıtı azaldı",
      StructureWentLowPower: "Yapı düşük güce geçti",
      StructureServicesOffline: "Yapı servisleri kapandı",
      StructureUnanchoring: "Yapı sökülüyor",
      TowerAlertMsg: "Starbase saldırı altında",
      TowerResourceAlertMsg: "Starbase yakıtı azaldı",
      OrbitalAttacked: "Gümrük ofisi saldırı altında",
      OrbitalReinforced: "Gümrük ofisi reinforced",
      WarDeclared: "Savaş ilan edildi",
      DeclareWar: "Savaş ilan edildi",
      CorpWarDeclaredMsg: "Şirkete savaş ilan edildi",
      CorpWarDeclaredV2: "Şirkete savaş ilan edildi",
      AllWarDeclaredMsg: "İttifaka savaş ilan edildi",
      AllianceWarDeclaredV2: "İttifaka savaş ilan edildi",
      CorpWarFightingLegalMsg: "Savaş: çatışma artık serbest",
      CorpBecameWarEligible: "Şirkete artık savaş ilan edilebilir",
      CorpAppNewMsg: "Yeni şirket başvurusu",
      CorpAppInvitedMsg: "Şirkete davet",
      CorpAppAcceptMsg: "Şirket başvurusu kabul edildi",
      CorpAppRejectMsg: "Şirket başvurusu reddedildi",
      CharAppAcceptMsg: "Başvuran şirkete katıldı",
      CharAppWithdrawMsg: "Başvuru geri çekildi",
      CharLeftCorpMsg: "Üye şirketten ayrıldı",
      CorpKicked: "Şirketten atıldı",
      CorpNewCEOMsg: "Yeni şirket CEO'su",
      SovStructureReinforced: "Sov yapısı reinforced",
      SovStructureDestroyed: "Sov yapısı yok edildi",
      EntosisCaptureStarted: "Entosis başladı",
      MoonminingExtractionStarted: "Ay çıkarması başladı",
      MoonminingExtractionFinished: "Ay çıkarması kırılmaya hazır",
      MoonminingAutomaticFracture: "Ay parçası kendiliğinden kırıldı",
      MoonminingExtractionCancelled: "Ay çıkarması iptal edildi",
      MoonminingLaserFired: "Ay parçası kırıldı",
    },
    notif_note: "Oyundan en sık 10 dakikada bir okunur. Tırnak içindeki yazıyı başka bir oyuncu yazmıştır.",
    losses_title: "Son kayıplar",
    losses_none: "Kayıp yok.",
    losses_window: (days) => `son ${days} gün`,
    losses_total: (isk) => `${isk} ISK kayıp`,
    losses_final_blow: "Son vuruş",
    losses_attackers: (n) => `${n} saldırgan`,
    losses_value: "Tahmini değer",
    losses_hull: "Gövde",
    losses_dropped: "Düşen",
    losses_unpriced: "Jita fiyatı yok",
    losses_slot: { high: "High slotlar", mid: "Mid slotlar", low: "Low slotlar", rig: "Rigler", subsystem: "Subsystem'ler", drones: "Drone'lar", implants: "İmplantlar", cargo: "Kargo" },
    losses_dropped_qty: (n) => `${n} düştü`,
    losses_note: "Değer, kayıp anındaki değil şimdiki Jita satış fiyatlarıyladır. Fiti görmek için kaybı açın.",
    alert_contracts: (n) => `kabul bekleyen ${n} kontrat`,

    lang_label: "Dil",

    orders_title: "Pazar emirleri",
    orders_none: "Açık emir yok.",
    orders_count: (n) => `${n} emir`,
    orders_sell_value: "Satış emirleri",
    orders_buy_escrow: "Alış emirleri (escrow)",
    orders_outbid: "Geçilen",
    orders_outbid_hint: "Aynı istasyon veya yapıdaki rakip bir emrin fiyatta geçtiği emirler.",
    orders_col_item: "Ürün",
    orders_col_side: "Yön",
    orders_col_price: "Fiyat",
    orders_col_left: "Kalan",
    orders_col_status: "Emir defteri",
    orders_col_expires: "Kalan süre",
    orders_side: { sell: "Satış", buy: "Alış" },
    orders_best: "En iyi fiyat",
    orders_outbid_by: (price) => `Geçildi: ${price}`,
    orders_ahead: (n) => `${n} emir önde`,
    orders_outbid_detail: (diff, percent, volume) => `${diff} (%${percent}) farkla geçildi; önde ${volume} adet var`,
    orders_unavailable: "Karşılaştırılamıyor",
    orders_unavailable_hint: "Bu yapının pazarı herkese açık değil; rakip emirler okunamıyor.",
    orders_corp: "corp",
    orders_note: "Her emir, aynı ürünün aynı istasyon veya yapıdaki herkese açık emirleriyle karşılaştırılır; eşit fiyat geçilme sayılmaz. Alış emirleri ayrıca bölge menzilli emirlerle ve aynı sistemdeki daha geniş menzilli emirlerle yarışır. PLEX emirleri küresel PLEX pazarıyla karşılaştırılır.",
    alert_orders: (n) => `${n} emir geçildi`,

    commit_title: "Haftalık taahhüt",
    commit_week_left: (t) => `Haftanın bitmesine ${t}`,
    commit_week_over: "Hafta bitti",
    commit_to: (name) => `alıcı: ${name}`,
    commit_counted: (names) => `sayılan: ${names}`,
    commit_excluded: (names) => `hariç: ${names}`,
    commit_col_item: "Ürün",
    commit_col_target: "Taahhüt",
    commit_col_delivered: "Kontratta",
    commit_col_hangar: "Hangarda",
    commit_col_planets: "Gezegende",
    commit_col_progress: "Eldeki",
    commit_col_projected: "Hafta sonunda",
    commit_col_status: "Durum",
    commit_open: (n) => `${n} henüz açık`,
    commit_planets_end: (n) => `hafta sonunda ${n}`,
    commit_missing: (n) => `${n} eksik`,
    commit_status: { delivered: "Teslim edildi", contracted: "Kontratta", ready: "Kontrata hazır", on_planets: "Gezegenden taşı", on_track: "Yetişir", short: "Eksik", unknown_item: "Bilinmeyen ürün" },
    commit_done: (done, total) => `${total} kalemden ${done} tamam`,
    commit_not_counted: (what, names) => `${what} şu karakterler için sayılmadı: ${names} (girişte bu izin yok).`,
    commit_source: { planets: "Gezegenler", hangar: "Hangarlar", contracts: "Kontratlar", items: "Ürünler" },
    commit_note: "Kontratta: bu hafta (Pazartesi–Pazar) açılan item exchange kontratları; tamamlananlar teslim sayılır. \"Gezegende\", koloninin oyunda son görüntülendiği andan simüle edilir. Hafta sonu rakamı o zamana kadar hiçbir şeye dokunulmadığını varsayar: daha önce biten extractor'lar yeniden başlatılmış sayılmaz.",

    radar_watch_add: "Ekle",
    radar_watch_placeholder: "Pilot, corporation ya da alliance'ın tam adı",
    radar_watch_input: "İzlenecek isim",
    radar_watch_remove: (name) => `${name} izlemesini bırak`,
    radar_watch_sample: "Örnek veri: izleme listesi burada değiştirilemez.",

    intel_title: "Intel sorgusu",
    intel_input: "Sorgulanacak isim",
    intel_placeholder: "Tam ad: pilot, corporation, alliance ya da sistem",
    intel_entity: "Pilot / corp / alliance",
    intel_system: "Sistem",
    intel_hint: "Tam adı yazın, sonra ne olduğunu seçin. Enter; pilot, corporation ya da alliance olarak sorgular.",
    intel_loading: "zKillboard'a soruluyor…",
    intel_sample: "Örnek veri: her sorgu aynı uydurma sonucu gösterir.",
    intel_open_zkb: "zKillboard'da aç",
    intel_watch: "İzleme listesine ekle",
    intel_watched: "İzleme listesinde",
    intel_kind: { character: "Pilot", corporation: "Corporation", alliance: "Alliance" },
    intel_members: (n) => `${n} üye`,
    intel_sec_status: (s) => `security status ${s}`,
    intel_destroyed: "Yok ettiği gemi",
    intel_lost: "Kaybettiği gemi",
    intel_isk_destroyed: "Yok ettiği ISK",
    intel_isk_lost: "Kaybettiği ISK",
    intel_solo: "Solo kill",
    intel_danger: "Tehlike oranı",
    intel_active_in: "Aktif olduğu yerler",
    intel_ships_used: "Kullandığı gemiler",
    intel_flies_with: "Birlikte uçtukları",
    intel_victims: "En çok vurdukları",
    intel_killed_by: "Onu vuranlar",
    intel_ships_lost: "Kaybettiği gemiler",
    intel_recent: "Son kill'ler",
    intel_no_kills: "zKillboard'da kill yok.",
    intel_col_when: "Zaman",
    intel_col_where: "Sistem",
    intel_col_victim: "Kurban",
    intel_col_ship: "Gemisi",
    intel_col_by: "Kim",
    intel_col_pilots: "Pilot",
    intel_col_value: "Değer",
    intel_last_hour: "Son bir saat",
    intel_ship_kills: "Gemi kill'i",
    intel_pod_kills: "Pod kill'i",
    intel_npc_kills: "NPC kill'i",
    intel_jumps: "Jump",
    intel_player_kills: "Oyuncu kill'leri",
    intel_24h: "24 saat",
    intel_7d: "7 gün",
    intel_30d: "30 gün",
    intel_gates: "Gate'ler",
    intel_dead_end: "Çıkmaz sistem",
    intel_top_attackers: "Burada kim vuruyor (30 gün)",
    intel_victim_ships: "Burada ne ölüyor (30 gün)",
    intel_npc: "NPC",
    intel_internal: "Kendi içinde",
    intel_band: { high: "High sec", low: "Low sec", null: "Null sec" },
    intel_note: "zKillboard'daki son kill ve kayıplardan; toplamlar tüm zamanlar içindir. Bir sisteme ya da gruba tıklayarak onu sorgulayabilirsiniz.",

    expired: "Bitti",
    less_than_minute: "< 1 dk",
    dur_d: "g",
    dur_h: "sa",
    dur_m: "dk",
    section_error: (msg) => `Bu bölüm yüklenemedi: ${msg}`,
    render_error: (msg) => `Bu bölüm görüntülenemedi: ${msg}`,
    weekdays: ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"],
    months: ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"],
  },
};
const LANGS = { en: "English", tr: "Türkçe" };
const LANG_KEY = "eve-wingman-lang";
function pickLanguage() {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved && Object.hasOwn(STRINGS, saved)) return saved;
  } catch {
    // storage is blocked: fall back to the browser's language
  }
  return (navigator.language ?? "").toLowerCase().startsWith("tr") ? "tr" : "en";
}
const LANG = pickLanguage();
const S = { ...STRINGS.en, ...STRINGS[LANG] };
document.documentElement.lang = LANG;

// ---- config --------------------------------------------------------------------------

const params = new URLSearchParams(location.search);
// Set by scripts/build-demo.mjs in the public demo, which has no server behind it.
const DEMO = document.documentElement.hasAttribute("data-demo");
const SAMPLE = DEMO || params.has("sample");
const DATA_URL = SAMPLE ? "sample-summary.json" : "/api/summary";
const REFETCH_MS = 5 * 60_000;
const TICK_MS = 60_000;
const LOGIN_POLL_MS = 1500;
const LOGIN_POLL_MAX_FAILURES = 5;
const HOUR = 3_600_000;
const RED_BELOW_MS = 3 * HOUR;
const YELLOW_BELOW_MS = 24 * HOUR;
const FILL_RED = 80;
const FILL_YELLOW = 60;

// ---- DOM helpers ---------------------------------------------------------------------

/** Creates an element. Children: strings/numbers become text nodes; null/false are skipped. */
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const $ = (sel) => document.querySelector(sel);
const errorBox = (msg) => el("div", { class: "error" }, String(msg));
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const sectionError = (x) => (isObj(x) && typeof x.error === "string" ? x.error : null);
const charName = (c) => (isObj(c) && typeof c.character === "string" ? c.character : "?");

// ---- time formatting ----------------------------------------------------------------

/** "3 d 4 h", "2 h 58 m", "45 m", "< 1 m". */
function formatDuration(ms) {
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 1) return S.less_than_minute;
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d} ${S.dur_d} ${h} ${S.dur_h}`;
  if (h > 0) return `${h} ${S.dur_h} ${m} ${S.dur_m}`;
  return `${m} ${S.dur_m}`;
}

/** Age in its largest unit: "3 h", "2 d". */
const formatAge = (ms) => {
  const text = formatDuration(ms);
  return text === S.less_than_minute ? text : text.split(" ").slice(0, 2).join(" ");
};

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?([+-]\d{2}:\d{2}|Z)$/;

/**
 * Formats a `_local` ISO string (wall clock + offset in the configured zone) as
 * "Mon 23 Nov 21:45" without converting it to the browser's zone.
 */
function formatLocal(iso) {
  if (typeof iso !== "string") return "";
  const m = LOCAL_RE.exec(iso);
  if (!m) return iso;
  const [, y, mo, d, hh, mm] = m;
  const wd = new Date(Date.UTC(+y, +mo - 1, +d)).getUTCDay();
  // Show the year when it is not this year, so an old finished job doesn't look like it is in the future.
  const year = +y === new Date().getFullYear() ? "" : ` ${y}`;
  return `${S.weekdays[wd]} ${+d} ${S.months[+mo - 1]}${year} ${hh}:${mm}`;
}

/** "21:45" part of a `_local` ISO string. */
function formatLocalClock(iso) {
  const m = typeof iso === "string" ? LOCAL_RE.exec(iso) : null;
  return m ? `${m[4]}:${m[5]}` : "";
}

const parseMs = (iso) => {
  const t = typeof iso === "string" ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : t;
};

// ---- sample-mode time shift ---------------------------------------------------------

const TIME_KEY = /(^generated_at|^timestamp|^as_of|^full_at|_time|_date|^date|^date_[a-z]+?|^last_update|^time|^since|^last_seen|^issued|^expires|^week_start|^week_end|^newest|^oldest)(_local)?$/;

/** Re-renders an offset ISO string shifted by `delta` ms, keeping its UTC offset. */
function shiftIso(iso, delta) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const shifted = t + delta;
  // A date without a time (mining ledger days) moves by whole days and stays a date.
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return new Date(t + Math.round(delta / 86_400_000) * 86_400_000).toISOString().slice(0, 10);
  if (iso.endsWith("Z")) return new Date(shifted).toISOString().replace(/\.\d{3}Z$/, "Z");
  const off = iso.slice(-6); // "+03:00"
  const sign = off[0] === "-" ? -1 : 1;
  const offMs = sign * (Number(off.slice(1, 3)) * 60 + Number(off.slice(4, 6))) * 60_000;
  return new Date(shifted + offMs).toISOString().replace(/\.\d{3}Z$/, off);
}

function shiftTimes(value, delta) {
  if (Array.isArray(value)) return value.map((v) => shiftTimes(v, delta));
  if (!isObj(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = typeof v === "string" && TIME_KEY.test(k) ? shiftIso(v, delta) : shiftTimes(v, delta);
  }
  return out;
}

// ---- live countdowns ----------------------------------------------------------------

/**
 * Elements whose text depends on the current time. Each entry has an `update(now)`
 * that rewrites text/classes; all are re-run once a minute.
 */
let tickers = [];

function addTicker(update) {
  tickers.push(update);
  update(Date.now());
}

function runTickers() {
  const now = Date.now();
  for (const t of tickers) {
    try {
      t(now);
    } catch (err) {
      console.warn(err);
    }
  }
  renderLastUpdated(now);
}

function urgencyClass(msLeft) {
  if (msLeft <= 0 || msLeft < RED_BELOW_MS) return "lvl-red";
  if (msLeft < YELLOW_BELOW_MS) return "lvl-yellow";
  return "";
}

// ---- sections -----------------------------------------------------------------------

function setSection(id, title, build) {
  const section = document.getElementById(id);
  const h2 = section.querySelector("h2");
  h2.replaceChildren(el("span", null, title));
  const body = section.querySelector(".panel-body");
  try {
    const { nodes, count } = build();
    if (count) h2.append(el("span", { class: "count" }, count));
    body.replaceChildren(...nodes);
  } catch (err) {
    console.error(err);
    body.replaceChildren(errorBox(S.render_error(err?.message ?? String(err))));
  }
}

/** First run: with no character logged in, says so once at the top instead of "No characters." in every panel. */
function renderWelcome(logins) {
  const box = document.getElementById("welcome");
  const list = characterList(logins);
  box.hidden = SAMPLE || !Array.isArray(list) || list.length > 0;
  // Every character panel would repeat "no characters" as an error; the card above already says it.
  document.body.classList.toggle("first-run", !box.hidden);
  if (box.hidden) return;
  const btn = el("button", { type: "button", class: "btn btn-primary login-again" }, S.login);
  btn.disabled = loginBusy;
  btn.addEventListener("click", () => startLogin());
  box.replaceChildren(el("p", null, el("strong", null, S.welcome_title)), el("p", null, S.welcome_text), el("p", { class: "muted" }, S.welcome_more), el("p", null, btn));
}

/** Characters whose login lacks scopes; the whole panel is hidden when there are none. */
function renderLogins(logins) {
  const section = document.getElementById("logins");
  const err = sectionError(logins);
  const missing = (characterList(logins) ?? []).filter((c) => isObj(c) && Array.isArray(c.missing_scopes) && c.missing_scopes.length);
  section.hidden = !err && !missing.length;
  if (section.hidden) return;
  setSection("logins", S.login_panel_title, () => {
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const cards = el("div", { class: "cards" });
    for (const c of missing) {
      const btn = el("button", { type: "button", class: "btn login-again" }, S.login_again);
      btn.setAttribute("aria-label", `${S.login_again}: ${charName(c)}`);
      btn.disabled = loginBusy;
      btn.addEventListener("click", () => startLogin(c.character_id));
      cards.append(
        el("div", { class: "card warn login-row" },
          el("div", null,
            el("strong", null, charName(c)),
            el("ul", { class: "scope-list" }, c.missing_scopes.map((s) => el("li", null, s)))),
          btn),
      );
    }
    const note = el("div", { class: "login-note" }, S.login_panel_note,
      el("a", { href: S.login_dev_url, target: "_blank", rel: "noopener noreferrer" }, S.login_dev_link));
    return { nodes: [note, cards], count: S.login_panel_count(missing.length) };
  });
}

/** Error message that keeps `name` from having data in `section`: the whole section's, or that character's. */
function listError(section, name) {
  if (!isObj(section)) return S.section_error("missing");
  const own = (Array.isArray(section.errors) ? section.errors : []).find((e) => charName(e) === name);
  return sectionError(section) ?? own?.error ?? null;
}

const objects = (list) => (Array.isArray(list) ? list.filter(isObj) : []);

/** Joins extractors, idle colonies and storage into one entry per colony (character + planet). */
function buildColonies(pi, st, fc) {
  const byKey = new Map();
  const get = (x) => {
    const key = JSON.stringify([charName(x), x.planet, x.system]);
    if (!byKey.has(key)) {
      byKey.set(key, {
        char: charName(x), planet: x.planet ?? x.system ?? "?", extractors: [], storage: [],
        idleReason: null, viewed: null, viewedLocal: "",
      });
    }
    const colony = byKey.get(key);
    if (parseMs(x.last_update) !== null) {
      colony.viewed = parseMs(x.last_update);
      colony.viewedLocal = x.last_update_local;
    }
    return colony;
  };
  for (const x of objects(pi?.extractors)) get(x).extractors.push({ product: x.product, end: parseMs(x.expiry_time), endLocal: x.expiry_time_local });
  for (const x of objects(pi?.idle_colonies)) get(x).idleReason = String(x.reason ?? "");
  // Estimated levels where there is a forecast, else the snapshot.
  const estimated = new Set();
  for (const f of objects(fc?.colonies)) {
    const colony = get(f);
    estimated.add(colony);
    colony.viewed = parseMs(f.as_of);
    colony.viewedLocal = f.as_of_local;
    for (const x of objects(f.structures)) {
      colony.storage.push({
        name: String(x.structure ?? "?"), fill: typeof x.fill_percent_now === "number" ? x.fill_percent_now : null,
        viewedFill: typeof x.fill_percent_snapshot === "number" ? x.fill_percent_snapshot : null,
        fullAt: parseMs(x.full_at), contents: objects(x.contents_now),
      });
    }
  }
  for (const x of objects(st?.structures)) {
    if (estimated.has(get(x))) continue;
    get(x).storage.push({ viewedFill: null, fullAt: null, name: String(x.structure ?? "?"), fill: typeof x.fill_percent === "number" ? x.fill_percent : null, contents: objects(x.contents) });
  }

  const colonies = [...byKey.values()];
  for (const c of colonies) {
    c.extractors.sort((a, b) => compare(a.end ?? Infinity, b.end ?? Infinity));
    c.storage.sort((a, b) => compare(b.fill ?? -1, a.fill ?? -1));
    c.end = c.extractors[0]?.end ?? null;
    c.fill = c.storage[0]?.fill ?? -1;
    c.fullAt = Math.min(Infinity, ...c.storage.map((x) => x.fullAt ?? Infinity));
    // A colony without any extractor is a factory planet, not a stopped one.
    c.factory = c.idleReason === "no extractors installed";
    c.stopped = c.idleReason !== null && !c.factory;
  }
  return colonies;
}

function colonyLevel(c, now) {
  const left = c.end === null ? Infinity : c.end - now;
  const toFull = c.fullAt - now;
  if (c.stopped || left < RED_BELOW_MS || c.fill >= FILL_RED || toFull < RED_BELOW_MS) return "lvl-red";
  if (left < YELLOW_BELOW_MS || c.fill >= FILL_YELLOW || toFull < YELLOW_BELOW_MS) return "lvl-yellow";
  return "";
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const soonest = (c) => (c.stopped ? -Infinity : c.end ?? Infinity);
const SORTS = {
  time: { label: S.pi_sort_time, compare: (a, b) => compare(soonest(a), soonest(b)) },
  fill: { label: S.pi_sort_fill, compare: (a, b) => compare(b.fill, a.fill) },
};
let sortBy = "time";
let applySort = () => {};

function setSort(key) {
  sortBy = key;
  applySort();
}

/** Short structure name: the planet type in front ("Barren Launchpad") repeats on every row. */
const shortStructure = (name) => /(Launchpad|Storage Facility|Command Center)$/.exec(name)?.[0] ?? name;

function colonyRow(c, pi, st) {
  const exCell = el("span", { class: "extractors", role: "cell" });
  if (!c.extractors.length) {
    const unknown = !c.idleReason && listError(pi, c.char) !== null;
    exCell.append(el("span", { class: c.stopped ? "stopped" : "muted" },
      c.stopped ? S.pi_stopped : c.factory ? S.pi_factory : unknown ? S.unknown : S.none));
  }
  for (const x of c.extractors) {
    const remaining = el("span", { class: "remaining num" });
    const line = el("span", { class: "ex-line" },
      el("span", { class: "product" }, x.product ?? S.pi_unknown_product),
      el("span", { class: "ends muted" }, formatLocal(x.endLocal)),
      remaining);
    exCell.append(line);
    addTicker((now) => {
      if (x.end === null) return;
      remaining.textContent = x.end <= now ? S.expired : formatDuration(x.end - now);
      line.className = `ex-line ${urgencyClass(x.end - now)}`.trim();
    });
  }

  const stCell = el("span", { class: "storage", role: "cell" });
  if (!c.storage.length) stCell.append(el("span", { class: "muted" }, listError(st, c.char) === null ? S.storage_empty : S.unknown));
  for (const x of c.storage) {
    const inner = el("span", { class: "fill-bar-in" });
    inner.style.width = `${Math.min(100, Math.max(0, x.fill ?? 0))}%`; // CSSOM: allowed by the CSP, unlike a style attribute
    const contents = x.contents.map((i) => `${i.item ?? "?"}: ${Number(i.amount ?? 0).toLocaleString("en-US")}`);
    const lvl = x.fill === null ? "" : x.fill >= FILL_RED ? "lvl-red" : x.fill >= FILL_YELLOW ? "lvl-yellow" : "";
    const viewed = x.viewedFill === null ? [] : [S.storage_viewed_fill(`${x.viewedFill.toFixed(1)}%`)];
    stCell.append(el("span", { class: `st-line ${lvl}`.trim(), title: [x.name, ...contents, ...viewed].join("\n") },
      el("span", { class: "muted" }, shortStructure(x.name)),
      el("span", { class: "fill-bar", "aria-hidden": "true" }, inner),
      el("span", { class: "remaining num" }, x.fill === null ? S.unknown : `${x.fill.toFixed(1)}%`)));
    if (x.fullAt !== null) {
      const when = el("span");
      stCell.append(when);
      addTicker((now) => {
        when.textContent = x.fullAt <= now ? S.storage_full : S.storage_full_in(formatDuration(x.fullAt - now));
        when.className = `st-full num ${urgencyClass(x.fullAt - now)}`.trim();
      });
    }
  }

  const viewed = el("span", { class: "viewed muted", role: "cell", title: formatLocal(c.viewedLocal) });
  addTicker((now) => {
    viewed.textContent = c.viewed === null ? S.none : S.ago(formatAge(now - c.viewed));
  });

  const row = el("div", { role: "row" },
    el("span", { class: "char", role: "cell" }, c.char),
    el("span", { class: "planet", role: "cell" }, c.planet),
    exCell, stCell, viewed);
  addTicker((now) => {
    row.className = `colony ${colonyLevel(c, now)}`.trim();
  });
  return row;
}

function renderPi(pi, st, fc, colonies) {
  setSection("pi", S.pi_title, () => {
    const nodes = [];
    if (sectionError(pi) !== null || !isObj(pi)) nodes.push(errorBox(S.pi_extractors_error(sectionError(pi) ?? "missing")));
    if (sectionError(st) !== null || !isObj(st)) nodes.push(errorBox(S.pi_storage_error(sectionError(st) ?? "missing")));

    if (sectionError(fc) !== null) nodes.push(errorBox(S.pi_forecast_error(sectionError(fc))));

    applySort = () => {};
    if (!colonies.length) {
      if (!nodes.length) nodes.push(el("div", { class: "empty" }, S.pi_none));
    } else {
      const head = el("div", { class: "colony colony-head", role: "row" },
        el("span", { role: "columnheader" }, S.pi_col_character),
        el("span", { role: "columnheader" }, S.pi_col_planet),
        el("span", { class: "ex-line", role: "columnheader" },
          el("span", null, S.pi_col_product), el("span", { class: "ends" }, S.pi_col_ends), el("span", { class: "remaining" }, S.pi_col_remaining)),
        el("span", { class: "st-line", role: "columnheader" },
          el("span", null, S.pi_col_storage), el("span"), el("span", { class: "remaining" }, S.pi_col_fill)),
        el("span", { class: "viewed", role: "columnheader" }, S.pi_col_viewed));
      const rows = el("div", { class: "rows", role: "table", "aria-labelledby": "pi-title" });
      const items = colonies.map((c) => ({ c, row: colonyRow(c, pi, st) }));
      const buttons = Object.entries(SORTS).map(([key, sort]) => {
        const b = el("button", { type: "button", class: "sort", "data-focus": `sort-${key}` }, sort.label);
        b.addEventListener("click", () => setSort(key));
        return [key, b];
      });
      applySort = () => {
        for (const [key, b] of buttons) b.setAttribute("aria-pressed", String(key === sortBy));
        rows.replaceChildren(head, ...items.slice().sort((a, b) => SORTS[sortBy].compare(a.c, b.c)).map((x) => x.row));
      };
      applySort();
      nodes.push(
        el("div", { class: "sorts", role: "group", "aria-label": S.pi_sort },
          el("span", { class: "muted", "aria-hidden": "true" }, S.pi_sort), buttons.map(([, b]) => b)),
        rows,
        el("div", { class: "when pi-note" }, objects(fc?.colonies).length ? S.pi_forecast_note : S.pi_storage_note));
    }

    const errors = new Map(); // both sections usually fail with the same message
    for (const e of [...objects(pi?.errors), ...objects(st?.errors), ...objects(fc?.errors)]) errors.set(`${charName(e)}: ${e.error ?? ""}`, true);
    if (errors.size) {
      nodes.push(el("h3", { class: "subhead" }, S.pi_errors_title));
      for (const msg of errors.keys()) nodes.push(errorBox(msg));
    }
    return { nodes, count: colonies.length ? S.pi_count(colonies.length) : null };
  });
}

function characterList(section) {
  return isObj(section) && Array.isArray(section.characters) ? section.characters : null;
}

function errorCard(c) {
  return el("div", { class: "card bad" },
    el("div", { class: "card-title" }, el("span", { class: "name" }, charName(c))),
    errorBox(c.error),
  );
}

const ROMAN = ["0", "I", "II", "III", "IV", "V"];

function renderSkills(sq) {
  setSection("skills", S.skills_title, () => {
    const err = sectionError(sq);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(sq);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    if (!chars.length) return { nodes: [el("div", { class: "empty" }, S.skills_none)] };

    const cards = el("div", { class: "cards" });
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c?.error === "string") {
        cards.append(errorCard(c));
        continue;
      }
      const empty = !!c.empty || !c.current;
      const paused = !!c.paused;
      const card = el("div", { class: `card ${empty ? "bad" : paused ? "warn" : ""}`.trim() });
      const title = el("div", { class: "card-title" }, el("span", { class: "name" }, charName(c)));
      if (empty) title.append(el("span", { class: "badge badge-red" }, S.skills_empty));
      else if (paused) title.append(el("span", { class: "badge badge-yellow" }, S.skills_paused));
      card.append(title);

      if (empty) {
        card.append(el("div", { class: "empty" }, S.skills_empty_text));
      } else {
        const cur = c.current;
        const lvl = ROMAN[cur.target_level] ?? String(cur.target_level ?? "");
        card.append(el("div", { class: "kv" }, el("span", null, S.skills_current), el("span", null, `${cur.skill ?? "?"} ${lvl}`)));
        if (paused) {
          card.append(el("div", { class: "kv" }, el("span", null, S.skills_queue_ends), el("span", null, S.skills_paused_text)));
        } else {
          const curEnd = parseMs(cur.finish_date);
          if (curEnd !== null) {
            const v = el("span", { class: "num" });
            card.append(el("div", { class: "kv" }, el("span", null, S.skills_current_ends), v));
            addTicker((now) => {
              v.textContent = curEnd - now <= 0 ? S.expired : formatDuration(curEnd - now);
            });
          }
          const qEnd = parseMs(c.queue_finish_date);
          if (qEnd !== null) {
            const v = el("span", { class: "num" });
            const when = el("div", { class: "when" },
              `${formatLocal(c.queue_finish_date_local)} · ${S.skills_queue_length(c.queue_length ?? 0)}`);
            card.append(el("div", { class: "kv" }, el("span", null, S.skills_queue_ends), v), when);
            addTicker((now) => {
              const left = qEnd - now;
              v.textContent = left <= 0 ? S.expired : formatDuration(left);
              card.classList.toggle("warn", left < YELLOW_BELOW_MS);
            });
          }
        }
      }
      cards.append(card);
    }
    return { nodes: [cards] };
  });
}

function renderIndustry(ind) {
  setSection("industry", S.industry_title, () => {
    const err = sectionError(ind);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(ind);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    if (!chars.length) return { nodes: [el("div", { class: "empty" }, S.industry_no_chars)] };

    let readyTotal = 0;
    const cards = el("div", { class: "cards" });
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c?.error === "string") {
        cards.append(errorCard(c));
        continue;
      }
      const jobs = Array.isArray(c.jobs) ? c.jobs : [];
      const card = el("div", { class: "card" });
      const badge = el("span", { class: "badge badge-green", hidden: "" });
      card.append(el("div", { class: "card-title" }, el("span", { class: "name" }, charName(c)), badge));
      if (!jobs.length) card.append(el("div", { class: "empty" }, S.industry_none));

      const readyFlags = [];
      const refreshCard = () => {
        const n = readyFlags.filter(Boolean).length;
        badge.hidden = n === 0;
        badge.textContent = S.industry_ready_count(n);
        card.classList.toggle("good", n > 0);
      };
      jobs.forEach((j, i) => {
        const remaining = el("span", { class: "remaining num" });
        const meta = [j.activity, S.industry_runs(j.runs ?? 0), j.location].filter(Boolean).join(" · ");
        const row = el("div", { class: "job" },
          el("div", { class: "job-top" }, el("span", { class: "product" }, j.product ?? j.blueprint ?? "?"), remaining),
          el("div", { class: "job-meta" }, meta,
            typeof j.probability === "number" ? ` · ${S.industry_probability(j.probability)}` : null),
          el("div", { class: "when" }, formatLocal(j.end_date_local)),
        );
        const end = parseMs(j.end_date);
        addTicker((now) => {
          const ready = jobReady(j, now);
          readyFlags[i] = ready;
          row.classList.toggle("ready", ready);
          if (ready) remaining.textContent = S.industry_ready;
          else if (j.status === "paused") remaining.textContent = S.industry_paused;
          else remaining.textContent = end === null ? "" : formatDuration(end - now);
          refreshCard();
        });
        card.append(row);
      });
      readyTotal += readyFlags.filter(Boolean).length;
      cards.append(card);
    }
    return { nodes: [cards], count: readyTotal ? S.industry_ready_count(readyTotal) : null };
  });
}

let blueprintFilter = "";
const openBlueprintCards = new Set();

function renderBlueprints(bp) {
  setSection("blueprints", S.blueprints_title, () => {
    const err = sectionError(bp);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(bp);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    if (!chars.length) return { nodes: [el("div", { class: "empty" }, S.blueprints_no_chars)] };

    const filter = el("input", { type: "search", class: "bp-filter", placeholder: S.blueprints_filter, "aria-label": S.blueprints_filter, autocomplete: "off", "data-focus": "bp-filter" });
    filter.value = blueprintFilter;
    const cards = el("div", { class: "cards bp-cards" });
    const rowsByCard = [];
    let allOriginals = 0;
    let allCopies = 0;
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c?.error === "string") {
        cards.append(errorCard(c));
        continue;
      }
      const list = Array.isArray(c.blueprints) ? c.blueprints.filter(isObj) : [];
      const originals = Number(c.originals) || 0;
      const copies = Number(c.copies) || 0;
      allOriginals += originals;
      allCopies += copies;
      const name = charName(c);
      const details = el("details", { class: "card bp-card" });
      details.open = openBlueprintCards.has(name);
      details.addEventListener("toggle", () => (details.open ? openBlueprintCards.add(name) : openBlueprintCards.delete(name)));
      details.append(el("summary", { class: "card-title" }, el("span", { class: "name" }, name),
        el("span", { class: "muted num" }, S.blueprints_totals(originals, copies))));
      if (!list.length) details.append(el("div", { class: "empty" }, S.blueprints_none));
      const rows = list.map((b) => {
        const kind = b.kind === "copy" ? S.blueprints_copy : S.blueprints_original;
        const meta = [
          kind,
          b.kind === "copy" && typeof b.runs === "number" ? S.blueprints_runs(b.runs) : null,
          `ME ${b.me ?? 0}`,
          `TE ${b.te ?? 0}`,
          [b.location, b.container ? `(${b.container})` : null].filter(Boolean).join(" "),
        ].filter(Boolean).join(" · ");
        const row = el("div", { class: "job bp-row" },
          el("div", { class: "job-top" }, el("span", { class: "product" }, b.blueprint ?? "?"),
            el("span", { class: "muted num" }, `×${b.count ?? 1}`)),
          el("div", { class: "job-meta" }, meta));
        details.append(row);
        return { row, text: String(b.blueprint ?? "").toLowerCase() };
      });
      const none = el("div", { class: "empty", hidden: "" }, S.blueprints_no_match);
      details.append(none);
      if (c.truncated) details.append(el("div", { class: "job-meta" }, S.blueprints_truncated(list.length)));
      rowsByCard.push({ details, rows, none });
      cards.append(details);
    }
    const apply = () => {
      const q = blueprintFilter.trim().toLowerCase();
      for (const { details, rows, none } of rowsByCard) {
        let shown = 0;
        for (const r of rows) {
          const ok = !q || r.text.includes(q);
          r.row.hidden = !ok;
          if (ok) shown++;
        }
        none.hidden = !q || shown > 0 || !rows.length;
        if (q && shown) details.open = true;
      }
    };
    filter.addEventListener("input", () => {
      blueprintFilter = filter.value;
      apply();
    });
    apply();
    return { nodes: [filter, cards], count: allOriginals + allCopies ? S.blueprints_totals(allOriginals, allCopies) : null };
  });
}

// Blueprint profit has its own endpoint: pricing every blueprint is slow, so it loads apart from the summary.
const COST_BASES = ["buy", "sell"];
const COST_STALE_MS = 15 * 60_000;
const costUrl = (basis) => (SAMPLE ? "sample-blueprint-cost.json" : `/api/blueprint-cost?basis=${basis}`);
let costBasis = "buy";
const costState = { buy: {}, sell: {} }; // per basis: { data, error, loading, at }

async function loadCost(basis) {
  const st = costState[basis];
  if (st.loading || (st.at && Date.now() - st.at < COST_STALE_MS)) return;
  st.loading = true;
  renderBlueprintCost();
  try {
    const res = await fetch(costUrl(basis), { cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(S.http_error(res.status));
    let data = await res.json();
    if (SAMPLE) data = data?.[basis];
    if (!isObj(data)) throw new Error("unexpected response");
    Object.assign(st, { data, error: null, at: Date.now() });
  } catch (err) {
    console.warn("blueprint cost fetch failed:", err);
    Object.assign(st, { error: err?.message ?? String(err), at: null });
  } finally {
    st.loading = false;
    renderBlueprintCost();
  }
}

/** Loads the chosen basis once the Characters tab is on screen; a failed load is retried on the next call. */
function ensureCost() {
  if (tabKeys.length > 1 && currentTab === "characters") void loadCost(costBasis);
}

function renderBlueprintCost() {
  setSection("blueprint-cost", S.cost_title, () => {
    const st = costState[costBasis];
    const buttons = COST_BASES.map((key) => {
      const b = el("button", { type: "button", class: "sort", "aria-pressed": String(key === costBasis), "data-focus": `cost-${key}` }, S[`cost_basis_${key}`]);
      b.addEventListener("click", () => {
        costBasis = key;
        renderBlueprintCost();
        document.querySelector(`[data-focus="cost-${key}"]`)?.focus({ preventScroll: true });
        ensureCost();
      });
      return b;
    });
    const nodes = [el("div", { class: "sorts" }, el("span", { class: "muted" }, S.cost_basis_label), ...buttons)];
    if (st.error) nodes.push(errorBox(S.section_error(st.error)));
    const d = st.data;
    if (!isObj(d)) {
      if (!st.error) nodes.push(el("div", { class: "empty" }, S.cost_loading));
      return { nodes };
    }
    if (st.loading) nodes.push(el("div", { class: "job-meta" }, S.cost_refreshing));
    for (const e of Array.isArray(d.errors) ? d.errors.filter(isObj) : []) nodes.push(errorBox(`${charName(e)}: ${e.error ?? "?"}`));

    const rows = Array.isArray(d.blueprints) ? d.blueprints.filter(isObj) : [];
    if (!rows.length) nodes.push(el("div", { class: "empty" }, S.cost_none));
    else {
      const money = (x) => (typeof x === "number" ? el("td", { class: "r num", title: formatIsk(x) }, iskShort(x)) : el("td", { class: "r num muted" }, "?"));
      nodes.push(el("table", { class: "data-table cost-table" },
        el("thead", null, el("tr", null,
          el("th", null, S.cost_col_blueprint),
          el("th", { class: "r hide-narrow" }, S.cost_col_materials),
          el("th", { class: "r hide-narrow" }, S.cost_col_revenue),
          el("th", { class: "r" }, S.cost_col_profit),
          el("th", { class: "r" }, S.cost_col_margin))),
        el("tbody", null, rows.map((b) => {
          const copy = isObj(b.total);
          const v = copy ? b.total : isObj(b.per_run) ? b.per_run : {};
          const owners = (Array.isArray(b.owners) ? b.owners : []).map(charName).join(", ");
          const meta = [
            copy ? `${S.blueprints_copy} · ${S.blueprints_runs(b.runs ?? 0)}` : `${S.blueprints_original} · ${S.cost_per_run}`,
            owners,
          ].filter(Boolean).join(" · ");
          const missing = Array.isArray(b.missing_prices) ? b.missing_prices : [];
          const profit = money(v.profit);
          if (typeof v.profit === "number") profit.classList.add(v.profit >= 0 ? "pos" : "neg");
          const materials = money(v.material_cost);
          const revenue = money(v.revenue);
          materials.classList.add("hide-narrow");
          revenue.classList.add("hide-narrow");
          return el("tr", null,
            el("td", null,
              el("span", { class: "product" }, b.blueprint ?? "?"),
              b.thin_market ? el("span", { class: "badge badge-yellow", title: S.cost_thin_hint }, S.cost_thin) : null,
              missing.length ? el("span", { class: "badge badge-red", title: missing.join(", ") }, S.cost_missing) : null,
              el("div", { class: "job-meta" }, meta)),
            materials, revenue, profit,
            el("td", { class: "r num" }, typeof b.margin_percent === "number" ? `${qtyFmt.format(Math.round(b.margin_percent))}%` : "?"));
        })),
      ));
    }
    const skipped = Array.isArray(d.skipped) ? d.skipped.length : 0;
    nodes.push(el("div", { class: "job-meta cost-note" }, [S.cost_note, skipped ? S.cost_skipped(skipped) : null].filter(Boolean).join(" ")));
    const total = Number(d.total_rows) || rows.length;
    return { nodes, count: total ? S.cost_count(rows.length, total) : null };
  });
}

const iskFmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatIsk = (n) => `${iskFmt.format(n)} ${S.wallet_isk}`;

function renderWallet(w) {
  setSection("wallet", S.wallet_title, () => {
    const err = sectionError(w);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(w);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    if (!chars.length) return { nodes: [el("div", { class: "empty" }, S.wallet_none)] };

    const tbody = el("tbody");
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c?.error === "string") {
        tbody.append(el("tr", null, el("td", { colspan: 2 }, el("strong", null, charName(c)), errorBox(c.error))));
        continue;
      }
      tbody.append(el("tr", null,
        el("td", null, charName(c)),
        el("td", { class: "amount num" }, typeof c.balance === "number" ? formatIsk(c.balance) : "?"),
      ));
    }
    const total = typeof w.total === "number"
      ? w.total
      : chars.reduce((a, c) => a + (typeof c?.balance === "number" ? c.balance : 0), 0);
    tbody.append(el("tr", { class: "total" }, el("td", null, S.wallet_total), el("td", { class: "amount num" }, formatIsk(total))));
    return { nodes: [el("table", { class: "wallet-table" }, tbody)] };
  });
}

function renderClones(cl) {
  setSection("clones", S.clones_title, () => {
    const err = sectionError(cl);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(cl);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    if (!chars.length) return { nodes: [el("div", { class: "empty" }, S.clones_no_chars)] };

    let readyCount = 0;
    const cards = el("div", { class: "cards" });
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c?.error === "string") {
        cards.append(errorCard(c));
        continue;
      }
      const card = el("div", { class: "card" });
      const badge = el("span", { class: "badge" });
      card.append(el("div", { class: "card-title" }, el("span", { class: "name" }, charName(c)), badge));
      const next = parseMs(c.next_jump_date);
      const nextVal = el("span", { class: "num" });
      card.append(el("div", { class: "kv" }, el("span", null, S.clones_next_jump), nextVal));
      if (next !== null) card.append(el("div", { class: "when" }, formatLocal(c.next_jump_date_local)));
      const ready = next === null || next <= Date.now();
      if (ready) readyCount++;
      addTicker((now) => {
        const r = next === null || next <= now;
        badge.className = `badge ${r ? "badge-green" : "badge-yellow"}`;
        badge.textContent = r ? S.clones_ready : formatDuration(next - now);
        nextVal.textContent = r ? S.clones_ready : formatDuration(next - now);
        card.classList.toggle("good", r);
      });
      if (c.home_station) card.append(el("div", { class: "kv" }, el("span", null, S.clones_home), el("span", null, c.home_station)));
      const imps = Array.isArray(c.active_implants) ? c.active_implants : null;
      card.append(el("div", { class: "kv" }, el("span", null, S.clones_implants),
        el("span", null, imps === null ? S.clones_implants_unknown : imps.length ? imps.join(", ") : S.clones_no_implants)));

      const clones = Array.isArray(c.jump_clones) ? c.jump_clones : [];
      if (!clones.length) card.append(el("div", { class: "empty" }, S.clones_none));
      else {
        card.append(el("div", { class: "when clone-head" }, S.clones_list(clones.length)));
        for (const j of clones) {
          const imp = Array.isArray(j.implants) ? j.implants : [];
          card.append(el("div", { class: "job", title: imp.join("\n") || null },
            el("div", { class: "job-top" },
              el("span", { class: "product" }, j.name ? `${j.name} · ${j.location ?? "?"}` : j.location ?? "?"),
              el("span", { class: "muted" }, S.clones_implant_count(imp.length))),
            imp.length ? el("div", { class: "job-meta" }, imp.join(", ")) : null,
          ));
        }
      }
      cards.append(card);
    }
    return { nodes: [cards], count: readyCount ? S.clones_ready_count(readyCount) : null };
  });
}

const dayFmt = new Intl.DateTimeFormat(LANG, { day: "numeric", month: "short", weekday: "short", timeZone: "UTC" });
/** "Mon, Dec 28" for a ledger date ("YYYY-MM-DD", an EVE day in UTC). */
const formatDay = (date) => {
  const t = typeof date === "string" ? Date.parse(`${date}T00:00:00Z`) : NaN;
  return Number.isNaN(t) ? String(date ?? "?") : dayFmt.format(t);
};
const MINING_ORES = 4;
const MINING_DAYS = 5;

function renderMining(mi) {
  setSection("mining", S.mining_title, () => {
    const err = sectionError(mi);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(mi);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    if (!chars.length) return { nodes: [el("div", { class: "empty" }, S.mining_no_chars)] };

    const isk = (n) => (typeof n === "number" ? S.mining_total(iskShort(n)) : "?");
    const qty = (n) => (typeof n === "number" ? qtyFmt.format(n) : "?");
    const line = (label, quantity, value) =>
      el("div", { class: "job" },
        el("div", { class: "job-top" }, el("span", { class: "product" }, label), el("span", { class: "num" }, isk(value))),
        el("div", { class: "job-meta" }, S.mining_units(qty(quantity))));
    const cards = el("div", { class: "cards" });
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c.error === "string") {
        cards.append(errorCard(c));
        continue;
      }
      const card = el("div", { class: "card" });
      const mined = typeof c.total_quantity === "number" && c.total_quantity > 0;
      card.append(el("div", { class: "card-title" }, el("span", { class: "name" }, charName(c)),
        mined ? el("span", { class: "badge badge-green" }, isk(c.sell_value)) : null));
      if (!mined) {
        card.append(el("div", { class: "empty" }, S.mining_none));
        cards.append(card);
        continue;
      }
      card.append(
        el("div", { class: "kv" }, el("span", null, S.mining_value), el("span", { class: "num" }, isk(c.sell_value))),
        el("div", { class: "kv" }, el("span", null, S.mining_buy_value), el("span", { class: "num" }, isk(c.buy_value))),
        el("div", { class: "kv" }, el("span", null, S.mining_days), el("span", { class: "num" }, qty(c.days_mined))),
        el("div", { class: "kv" }, el("span", null, S.mining_last), el("span", null, formatDay(c.last_date))),
      );
      const ores = objects(c.by_ore).slice(0, MINING_ORES);
      if (ores.length) card.append(el("div", { class: "when clone-head" }, S.mining_ores), ...ores.map((o) => line(o.ore ?? "?", o.quantity, o.sell_value)));
      const days = objects(c.by_day).slice(0, MINING_DAYS);
      if (days.length) card.append(el("div", { class: "when clone-head" }, S.mining_recent), ...days.map((d) => line(formatDay(d.date), d.quantity, d.sell_value)));
      const unpriced = Array.isArray(c.unpriced) ? c.unpriced : [];
      if (unpriced.length) card.append(el("div", { class: "when" }, S.mining_unpriced(unpriced.join(", "))));
      cards.append(card);
    }
    const total = mi.totals?.sell_value;
    return { nodes: [cards], count: typeof total === "number" && total > 0 ? isk(total) : null };
  });
}

const iskShort = (n) => {
  const a = Math.abs(n);
  const [d, u] = a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : a >= 1e3 ? [1e3, "K"] : [1, ""];
  return `${(n / d).toFixed(d === 1 ? 0 : 2)}${u ? ` ${u}` : ""}`;
};
const qtyFmt = new Intl.NumberFormat("en-US");

function renderTrading(wa) {
  setSection("trading", S.trading_title, () => {
    const err = sectionError(wa);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(wa);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    const t = isObj(wa.totals) ? wa.totals : {};
    const num = (x) => (typeof x === "number" ? x : 0);
    const stat = (label, value, cls, title) =>
      el("div", { class: `stat ${cls ?? ""}`.trim(), title: title ?? null },
        el("div", { class: "stat-label" }, label),
        el("div", { class: "stat-value num", title: formatIsk(num(value)) }, `${iskShort(num(value))} ISK`));
    const nodes = [
      el("div", { class: "stats" },
        stat(S.trading_sales, t.sales_isk),
        stat(S.trading_purchases, t.purchases_isk),
        stat(S.trading_fees, t.fees_and_taxes, "neg"),
        stat(S.trading_net, t.net, num(t.net) >= 0 ? "pos" : "neg", S.trading_net_hint),
      ),
    ];

    const top = Array.isArray(wa.top_sold) ? wa.top_sold : [];
    nodes.push(el("h3", { class: "subhead" }, S.trading_top_sold));
    if (!top.length) nodes.push(el("div", { class: "empty" }, S.trading_none));
    else {
      nodes.push(el("table", { class: "data-table" },
        el("thead", null, el("tr", null,
          el("th", null, S.trading_col_item), el("th", { class: "r" }, S.trading_col_qty),
          el("th", { class: "r hide-narrow" }, S.trading_col_avg), el("th", { class: "r" }, S.trading_col_isk))),
        el("tbody", null, top.map((x) => el("tr", null,
          el("td", null, x.item ?? "?"),
          el("td", { class: "r num" }, qtyFmt.format(num(x.quantity))),
          el("td", { class: "r num hide-narrow" }, iskShort(num(x.avg_price))),
          el("td", { class: "r num", title: formatIsk(num(x.isk)) }, iskShort(num(x.isk))),
        ))),
      ));
    }

    nodes.push(el("h3", { class: "subhead" }, S.trading_per_char));
    const tbody = el("tbody");
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c.error === "string") {
        tbody.append(el("tr", null, el("td", { colspan: 5 }, el("strong", null, charName(c)), errorBox(c.error))));
        continue;
      }
      tbody.append(el("tr", null,
        el("td", null, charName(c)),
        el("td", { class: "r num hide-narrow" }, qtyFmt.format(num(c.transactions))),
        el("td", { class: "r num" }, iskShort(num(c.sales_isk))),
        el("td", { class: "r num" }, iskShort(num(c.purchases_isk))),
        el("td", { class: `r num ${num(c.net) >= 0 ? "pos" : "neg"}`, title: formatIsk(num(c.net)) }, iskShort(num(c.net))),
      ));
    }
    nodes.push(el("table", { class: "data-table" },
      el("thead", null, el("tr", null,
        el("th", null, S.trading_col_char), el("th", { class: "r hide-narrow" }, S.trading_col_tx),
        el("th", { class: "r" }, S.trading_sales), el("th", { class: "r" }, S.trading_purchases),
        el("th", { class: "r", title: S.trading_net_hint }, S.trading_net))),
      tbody,
    ));
    return { nodes, count: typeof wa.days === "number" ? S.trading_days(wa.days) : null };
  });
}

// Income by source, from wallet_income: totals only; the tool has the per-day and per-session detail.
function renderIncome(wi) {
  setSection("income", S.income_title, () => {
    const err = sectionError(wi);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(wi);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    const t = isObj(wi.totals) ? wi.totals : {};
    const b = isObj(t.bounties) ? t.bounties : {};
    const num = (x) => (typeof x === "number" ? x : 0);
    const stat = (label, text, cls, title) =>
      el("div", { class: `stat ${cls ?? ""}`.trim(), title: title ?? null },
        el("div", { class: "stat-label" }, label),
        el("div", { class: "stat-value num" }, text));
    const isk = (x) => `${iskShort(num(x))} ISK`;
    const nodes = [
      el("div", { class: "stats" },
        stat(S.income_in, isk(t.income), "pos", formatIsk(num(t.income))),
        stat(S.income_out, isk(t.expenses), "neg", formatIsk(num(t.expenses))),
        stat(S.income_net, isk(t.net), num(t.net) >= 0 ? "pos" : "neg", S.trading_net_hint),
        stat(S.income_isk_hour, typeof b.isk_per_hour === "number" ? `~${iskShort(b.isk_per_hour)} ISK` : "–", "", S.income_isk_hour_hint),
      ),
    ];

    const groups = (Array.isArray(t.groups) ? t.groups : []).filter(isObj);
    if (!groups.length) nodes.push(el("div", { class: "empty" }, S.income_none));
    else {
      const cell = (x, cls) => el("td", { class: `r num ${num(x) ? cls : "muted"}`.trim(), title: formatIsk(num(x)) }, num(x) ? iskShort(num(x)) : "–");
      nodes.push(el("table", { class: "data-table" },
        el("thead", null, el("tr", null,
          el("th", null, S.income_col_source), el("th", { class: "r" }, S.income_in),
          el("th", { class: "r" }, S.income_out), el("th", { class: "r" }, S.income_net))),
        el("tbody", null, groups.map((g) => {
          const own = g.group === "own_transfers";
          return el("tr", { class: own ? "muted" : null },
            el("td", null, S.income_groups[g.group] ?? String(g.group ?? "?")),
            cell(g.income, own ? "" : "pos"), cell(g.expenses, own ? "" : "neg"),
            cell(g.net, own ? "" : num(g.net) >= 0 ? "pos" : "neg"));
        })),
      ));
    }

    if (num(b.ticks) > 0) {
      const best = isObj(b.best_tick) ? b.best_tick : null;
      const systems = (Array.isArray(b.systems) ? b.systems : []).filter(isObj).slice(0, 5).map((s) => s.system).join(", ");
      const parts = [
        S.income_bounty_line(num(b.ticks), num(b.sessions), num(b.session_hours)),
        best ? S.income_best_tick(iskShort(num(best.amount)), best.system) : null,
        systems ? S.income_systems(systems) : null,
      ].filter(Boolean);
      nodes.push(el("div", { class: "income-note muted", title: S.income_isk_hour_hint }, parts.join(" · ")));
    }
    for (const c of chars) if (isObj(c) && typeof c.error === "string") nodes.push(errorBox(`${charName(c)}: ${c.error}`));
    return { nodes, count: typeof wi.days === "number" ? S.trading_days(wi.days) : null };
  });
}

// ---- market prices --------------------------------------------------------------------
// Has its own endpoint: the lookup runs only when asked for, with the list in ?q=.

const MARKET_MAX_LINES = 30;
const MARKET_SIDES = ["sell", "buy"];
/** Smaller moves than this are not coloured. */
const MARKET_NOTABLE_PCT = 5;
let marketSide = "sell";
const marketState = { data: null, error: null, loading: false, seq: 0 };

// Built once and reused by every render, so the typed text and the caret survive.
const marketInput = el("textarea", { class: "market-input", rows: 2, spellcheck: "false", "aria-label": S.market_input_label, placeholder: S.market_placeholder, "data-focus": "market-input" });
const marketButton = el("button", { type: "button", class: "btn btn-primary", "data-focus": "market-lookup" }, S.market_lookup);
const marketForm = el("div", { class: "market-form" }, marketInput, marketButton);
marketInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  void loadMarket();
});
marketButton.addEventListener("click", () => void loadMarket());
/** The box grows with a pasted list, up to eight lines. */
const fitMarketInput = () => {
  marketInput.rows = Math.min(8, Math.max(2, marketInput.value.split("\n").length));
};
marketInput.addEventListener("input", fitMarketInput);

async function loadMarket() {
  const lines = marketInput.value.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return;
  const st = marketState;
  if (lines.length > MARKET_MAX_LINES) {
    st.error = S.market_too_many(MARKET_MAX_LINES);
    renderMarket();
    return;
  }
  const seq = ++st.seq;
  Object.assign(st, { loading: true, error: null });
  renderMarket();
  try {
    const url = SAMPLE ? "sample-market.json" : `/api/market?q=${encodeURIComponent(lines.join("\n"))}`;
    const res = await fetch(url, { cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : S.http_error(res.status));
    if (!isObj(data)) throw new Error("unexpected response");
    if (seq === st.seq) Object.assign(st, { data, error: null });
  } catch (err) {
    console.warn("market lookup failed:", err);
    if (seq === st.seq) st.error = err?.message ?? String(err);
  } finally {
    if (seq === st.seq) {
      st.loading = false;
      renderMarket();
    }
  }
}

/** "4.52", "950.00", "18.68 M": unit prices keep their decimals below 1000 ISK. */
const priceShort = (n) => (Math.abs(n) < 1000 ? iskFmt.format(n) : iskShort(n));

function renderMarket() {
  const focused = document.activeElement;
  const focusKey = focused && document.getElementById("market").contains(focused) ? focused.dataset?.focus : null;
  setSection("market", S.market_title, () => {
    const st = marketState;
    marketButton.disabled = st.loading;
    const nodes = [marketForm];
    if (SAMPLE) nodes.push(el("div", { class: "job-meta" }, S.market_sample));
    if (st.error) nodes.push(errorBox(S.section_error(st.error)));
    if (st.loading) nodes.push(el("div", { class: "empty" }, S.market_loading));
    const d = st.data;
    if (!isObj(d)) {
      if (!st.loading && !st.error) nodes.push(el("div", { class: "job-meta" }, S.market_hint));
      return { nodes };
    }

    const sell = marketSide === "sell";
    const unitKey = sell ? "sell_min" : "buy_max";
    const totalKey = sell ? "sell_total" : "instant_total";
    const missingKey = sell ? "no_sell_orders" : "not_fully_sold_at_once";
    /** Index of the best number: the lowest when buying, the highest when selling. */
    const best = (values) => {
      let at = -1;
      values.forEach((v, i) => {
        if (typeof v === "number" && v > 0 && (at < 0 || (sell ? v < values[at] : v > values[at]))) at = i;
      });
      return at;
    };
    const cell = (value, isBest, title, extra) =>
      el("td", { class: `r num${isBest ? " best" : ""}${typeof value === "number" ? "" : " muted"}`, title: title ?? null },
        typeof value === "number" ? priceShort(value) : S.none, extra ?? null);

    const items = objects(d.items);
    const totals = objects(d.totals);
    const hubs = totals.map((t) => t.hub);
    const unresolved = Array.isArray(d.unresolved) ? d.unresolved : [];
    if (unresolved.length) nodes.push(el("div", { class: "market-warn" }, S.market_unresolved(unresolved.join(", "))));
    for (const f of objects(d.failed)) nodes.push(errorBox(S.market_failed(f.item ?? "?", f.error ?? "?")));

    if (!items.length) nodes.push(el("div", { class: "empty" }, S.market_no_items));
    else {
      const buttons = MARKET_SIDES.map((key) => {
        const b = el("button", { type: "button", class: "sort", "aria-pressed": String(key === marketSide), "data-focus": `market-${key}` }, S[`market_side_${key}`]);
        b.addEventListener("click", () => {
          marketSide = key;
          renderMarket();
        });
        return b;
      });
      nodes.push(el("div", { class: "sorts" }, el("span", { class: "muted" }, S.market_side_label), ...buttons));

      const priceOf = (item, hub) => objects(item.prices).find((p) => p.hub === hub) ?? {};
      const tbody = el("tbody", null, items.map((item) => {
        const prices = hubs.map((h) => priceOf(item, h));
        const top = best(prices.map((p) => p[unitKey]));
        return el("tr", null,
          el("td", null, item.item ?? "?"),
          el("td", { class: "r num" }, qtyFmt.format(Number(item.quantity) || 1)),
          prices.map((p, i) => cell(p[unitKey], i === top, typeof p[unitKey] === "number" ? formatIsk(p[unitKey]) : null)));
      }));
      if (items.length > 1 || items.some((i) => Number(i.quantity) > 1)) {
        // A hub that lacks orders for part of the list has a smaller total, so it cannot be the best one.
        const missing = totals.map((t) => (Array.isArray(t[missingKey]) ? t[missingKey] : []));
        const top = best(totals.map((t, i) => (missing[i].length ? null : t[totalKey])));
        tbody.append(el("tr", { class: "total" },
          el("td", { colspan: 2 }, S.market_total),
          totals.map((t, i) => cell(t[totalKey] || null, i === top,
            [typeof t[totalKey] === "number" ? formatIsk(t[totalKey]) : null, missing[i].length ? S.market_incomplete(missing[i].join(", ")) : null].filter(Boolean).join("\n") || null,
            missing[i].length ? el("span", { class: "market-partial", "aria-hidden": "true" }, "*") : null))));
      }
      nodes.push(el("div", { class: "table-scroll" }, el("table", { class: "data-table market-table" },
        el("thead", null, el("tr", null,
          el("th", null, S.market_col_item), el("th", { class: "r" }, S.market_col_qty),
          hubs.map((h) => el("th", { class: "r" }, S.market_hubs[h] ?? h)))),
        tbody)));

      const h = d.history;
      const herr = sectionError(h);
      if (herr) nodes.push(errorBox(S.market_history_error(herr)));
      const rows = isObj(h) ? objects(h.items) : [];
      if (rows.length) {
        const byName = new Map(items.map((i) => [i.item, i]));
        const pct = (x, goodWhenUp) => {
          if (typeof x !== "number" || !Number.isFinite(x)) return el("td", { class: "r num muted" }, S.none);
          const r = Math.round(x) || 0; // no "-0%"
          return el("td", { class: `r num ${Math.abs(r) < MARKET_NOTABLE_PCT ? "" : (r > 0) === goodWhenUp ? "pos" : "neg"}`.trim() }, `${r > 0 ? "+" : ""}${qtyFmt.format(r)}%`);
        };
        nodes.push(el("h3", { class: "subhead" }, S.market_history_title(h.days ?? 30)));
        nodes.push(el("div", { class: "table-scroll" }, el("table", { class: "data-table market-table" },
          el("thead", null, el("tr", null,
            el("th", null, S.market_col_item), el("th", { class: "r" }, S.market_col_average),
            el("th", { class: "r hide-narrow" }, S.market_col_range), el("th", { class: "r" }, S.market_col_volume),
            el("th", { class: "r hide-narrow", title: S.market_change_hint }, S.market_col_change),
            el("th", { class: "r", title: S.market_now_hint }, S.market_col_now))),
          el("tbody", null, rows.map((r) => {
            if (!r.days_with_data) return el("tr", null, el("td", null, r.name ?? "?"), el("td", { class: "r muted", colspan: 5, title: r.note ?? null }, S.market_no_trades));
            const now = priceOf(byName.get(r.name) ?? {}, "jita")[unitKey];
            const change = pct(r.change_pct, true);
            change.classList.add("hide-narrow");
            return el("tr", null,
              el("td", null, r.name ?? "?"),
              el("td", { class: "r num", title: formatIsk(r.average_price) }, priceShort(r.average_price)),
              el("td", { class: "r num hide-narrow" }, `${priceShort(r.lowest)} – ${priceShort(r.highest)}`),
              el("td", { class: "r num" }, qtyFmt.format(Math.round(r.avg_daily_volume))),
              change,
              // Below the average is good news for a buyer, above it for a seller.
              pct(typeof now === "number" && r.average_price ? ((now - r.average_price) / r.average_price) * 100 : null, !sell));
          })))));
      }
      nodes.push(el("div", { class: "job-meta cost-note" }, S.market_note));
    }
    return { nodes, count: items.length ? S.market_count(items.length) : null };
  });
  if (focusKey) document.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

const CONTRACT_BADGE = { open: "badge-yellow", finished: "badge-green", failed: "badge-red" };
/** An open contract somebody else issued to this character and that can still be accepted. */
const contractToAccept = (k, now) => k.state === "open" && k.status === "outstanding" && k.role === "assignee" && (parseMs(k.date_expired) ?? 0) > now;

function renderContracts(ct) {
  setSection("contracts", S.contracts_title, () => {
    const err = sectionError(ct);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(ct);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    const num = (x) => (typeof x === "number" ? x : 0);
    const bucket = (side, state) => (isObj(ct.summary?.[side]?.[state]) ? ct.summary[side][state] : {});
    const stat = (label, b, cls) =>
      el("div", { class: `stat ${cls ?? ""}`.trim(), title: S.contracts_stats_hint },
        el("div", { class: "stat-label" }, label),
        el("div", { class: "stat-value num", title: formatIsk(num(b.price_total)) }, `${iskShort(num(b.price_total))} ISK`),
        el("div", { class: "when" }, S.contracts_count(num(b.count))));
    const nodes = [
      el("div", { class: "stats" },
        stat(S.contracts_issued_open, bucket("issued", "open")),
        stat(S.contracts_issued_finished, bucket("issued", "finished"), "pos"),
        stat(S.contracts_received_open, bucket("received", "open")),
        stat(S.contracts_received_finished, bucket("received", "finished"), "neg"),
      ),
    ];

    const seen = new Set();
    const tbody = el("tbody");
    let truncated = ct.truncated === true;
    for (const c of chars) {
      if (!isObj(c)) continue;
      if (typeof c.error === "string") {
        tbody.append(el("tr", null, el("td", { colspan: 6 }, el("strong", null, charName(c)), errorBox(c.error))));
        continue;
      }
      if (c.truncated) truncated = true;
      for (const k of objects(c.contracts)) {
        if (seen.has(k.contract_id)) continue;
        seen.add(k.contract_id);
        const given = objects(k.items).filter((i) => !i.requested);
        const what = k.title
          || (given.length ? `${given[0].item ?? "?"} × ${qtyFmt.format(num(given[0].quantity))}${given.length > 1 ? S.contracts_more(given.length - 1) : ""}` : null)
          || S.contracts_types[k.type] || S.contracts_types.unknown;
        const other = k.role === "issuer" ? k.acceptor ?? k.assignee : k.issuer;
        const badge = el("span", { class: "badge" });
        const end = parseMs(k.date_expired);
        addTicker((now) => {
          const expired = k.state === "open" && k.status === "outstanding" && end !== null && end <= now;
          badge.className = `badge ${expired ? "badge-red" : CONTRACT_BADGE[k.state] ?? ""}`.trim();
          badge.textContent = expired ? S.contracts_expired : S.contracts_state[k.state] ?? k.status ?? "?";
        });
        const amount = num(k.price) || num(k.reward);
        const percent = typeof k.price_percent_of_jita_buy === "number" ? `${k.price_percent_of_jita_buy}%` : "";
        tbody.append(el("tr", null,
          el("td", null, what,
            el("div", { class: "when" }, [S.contracts_types[k.type] ?? k.type, charName(c), k.location].filter(Boolean).join(" · "))),
          el("td", null, other ?? "?"),
          el("td", null, badge),
          el("td", { class: "r num", title: formatIsk(amount) }, iskShort(amount),
            !num(k.price) && num(k.reward) ? el("div", { class: "when" }, S.contracts_reward) : null),
          el("td", { class: "r num hide-narrow", title: typeof k.jita_buy_value === "number" ? formatIsk(k.jita_buy_value) : null }, percent),
          el("td", { class: "hide-narrow" }, formatLocal(k.date_completed_local ?? k.date_expired_local)),
        ));
      }
    }
    if (!tbody.children.length) nodes.push(el("div", { class: "empty" }, S.contracts_none));
    else {
      nodes.push(el("table", { class: "data-table" },
        el("thead", null, el("tr", null,
          el("th", null, S.contracts_col_contract), el("th", null, S.contracts_col_with), el("th", null, S.contracts_col_status),
          el("th", { class: "r" }, S.contracts_col_price),
          el("th", { class: "r hide-narrow", title: S.contracts_percent_hint }, S.contracts_col_percent),
          el("th", { class: "hide-narrow" }, S.contracts_col_when))),
        tbody,
      ));
    }
    if (truncated) nodes.push(el("div", { class: "job-meta" }, S.contracts_truncated));
    return { nodes, count: typeof ct.days === "number" ? S.contracts_days(ct.days) : null };
  });
}

// ---- market orders ---------------------------------------------------------------------

/** Text colour for a countdown: red under 3 h, yellow under a day. */
const urgencyText = (msLeft) => ({ "lvl-red": "neg", "lvl-yellow": "warn-text" })[urgencyClass(msLeft)] ?? "";
const outbidOrders = (od, name) => objects(ofChar(od, name)?.orders).filter((o) => o.outbid === true).length;

function renderOrders(od) {
  setSection("orders", S.orders_title, () => {
    const err = sectionError(od);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(od);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    const num = (x) => (typeof x === "number" ? x : 0);
    const rows = objects(chars)
      .flatMap((c) => objects(c.orders).map((o) => ({ ...o, character: charName(c) })))
      .sort((a, b) => Number(b.outbid === true) - Number(a.outbid === true) || String(a.item).localeCompare(String(b.item)));
    const sells = rows.filter((o) => o.side === "sell");
    const buys = rows.filter((o) => o.side === "buy");
    const outbid = rows.filter((o) => o.outbid === true).length;
    const sellValue = sells.reduce((a, o) => a + num(o.price) * num(o.volume_remain), 0);
    const escrow = buys.reduce((a, o) => a + num(o.escrow), 0);
    const stat = (label, value, sub, cls, title) =>
      el("div", { class: `stat ${cls ?? ""}`.trim(), title: title ?? null },
        el("div", { class: "stat-label" }, label),
        el("div", { class: "stat-value num" }, value),
        sub ? el("div", { class: "when" }, sub) : null);
    const nodes = [
      el("div", { class: "stats stats-3" },
        stat(S.orders_sell_value, `${iskShort(sellValue)} ISK`, S.orders_count(sells.length), "", formatIsk(sellValue)),
        stat(S.orders_buy_escrow, `${iskShort(escrow)} ISK`, S.orders_count(buys.length), "", formatIsk(escrow)),
        stat(S.orders_outbid, String(outbid), null, outbid ? "neg" : "", S.orders_outbid_hint)),
    ];
    for (const c of objects(chars)) if (typeof c.error === "string") nodes.push(errorBox(`${charName(c)}: ${c.error}`));

    if (!rows.length) nodes.push(el("div", { class: "empty" }, S.orders_none));
    else {
      nodes.push(el("div", { class: "table-scroll" }, el("table", { class: "data-table" },
        el("thead", null, el("tr", null,
          el("th", null, S.orders_col_item), el("th", null, S.orders_col_side),
          el("th", { class: "r" }, S.orders_col_price), el("th", { class: "r" }, S.orders_col_left),
          el("th", null, S.orders_col_status), el("th", { class: "r hide-narrow" }, S.orders_col_expires))),
        el("tbody", null, rows.map((o) => {
          const left = el("span");
          const end = parseMs(o.expires);
          addTicker((now) => {
            if (end === null) return;
            left.textContent = end <= now ? S.expired : formatDuration(end - now);
            left.className = urgencyText(end - now);
          });
          const detail = typeof o.outbid_by === "number" && typeof o.outbid_by_percent === "number"
            ? S.orders_outbid_detail(formatIsk(o.outbid_by), o.outbid_by_percent, qtyFmt.format(num(o.volume_ahead)))
            : typeof o.best_price === "number" ? formatIsk(o.best_price) : null;
          const status = o.outbid === true
            ? [el("span", { class: "badge badge-red", title: detail },
              typeof o.best_price === "number" ? S.orders_outbid_by(priceShort(o.best_price)) : S.orders_outbid),
              typeof o.orders_ahead === "number" && o.orders_ahead > 0 ? el("div", { class: "when", title: detail }, S.orders_ahead(o.orders_ahead)) : null]
            : o.outbid === false ? el("span", { class: "badge badge-green" }, S.orders_best)
            : typeof o.compare_unavailable === "string" ? el("span", { class: "badge", title: S.orders_unavailable_hint }, S.orders_unavailable)
            : el("span", { class: "muted", title: o.compare_error ?? null }, S.none);
          return el("tr", null,
            el("td", null, o.item ?? "?", o.is_corporation ? el("span", { class: "badge" }, S.orders_corp) : null,
              el("div", { class: "when" }, [o.character, o.location].filter(Boolean).join(" · "))),
            el("td", null, el("span", { class: `badge ${o.side === "buy" ? "badge-yellow" : ""}`.trim() }, S.orders_side[o.side] ?? o.side ?? "?")),
            el("td", { class: "r num", title: typeof o.price === "number" ? formatIsk(o.price) : null }, typeof o.price === "number" ? priceShort(o.price) : "?"),
            el("td", { class: "r num" }, `${qtyFmt.format(num(o.volume_remain))} / ${qtyFmt.format(num(o.volume_total))}`),
            el("td", null, status),
            el("td", { class: "r num hide-narrow", title: formatLocal(o.expires_local) }, left));
        })))));
      nodes.push(el("div", { class: "job-meta cost-note" }, S.orders_note));
    }
    return { nodes, count: rows.length ? S.orders_count(rows.length) : null };
  });
}

// ---- weekly commitment -----------------------------------------------------------------

const COMMIT_COVERED = new Set(["delivered", "contracted", "ready"]);
const commitBadge = (s) => (COMMIT_COVERED.has(s) ? "badge-green" : s === "short" || s === "unknown_item" ? "badge-red" : "badge-yellow");

/** Progress of this week's promised deliveries; the panel is hidden until a commitment is saved. */
function renderCommitment(cm) {
  const section = document.getElementById("commitment");
  const err = sectionError(cm);
  section.hidden = !err && !(isObj(cm) && cm.configured === true);
  if (section.hidden) return;
  setSection("commitment", S.commit_title, () => {
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const n = (x) => qtyFmt.format(typeof x === "number" ? x : 0);
    const items = objects(cm.items);
    const names = (list) => (Array.isArray(list) ? list.join(", ") : "");
    const weekLeft = el("strong");
    const end = parseMs(cm.week_end);
    addTicker((now) => {
      weekLeft.textContent = end === null ? "" : end <= now ? S.commit_week_over : S.commit_week_left(formatDuration(end - now));
    });
    const nodes = [
      el("div", { class: "commit-head", title: formatLocal(cm.week_end_local) }, weekLeft,
        el("span", { class: "muted" }, [
          cm.label, cm.to ? S.commit_to(cm.to) : null,
          names(cm.characters) ? S.commit_counted(names(cm.characters)) : null,
          names(cm.excluded) ? S.commit_excluded(names(cm.excluded)) : null,
        ].filter(Boolean).join(" · "))),
    ];
    for (const e of objects(cm.errors)) {
      nodes.push(errorBox(`${[S.commit_source[e.source] ?? e.source, e.character].filter(Boolean).join(" · ")}: ${e.error ?? "?"}`));
    }

    nodes.push(el("div", { class: "table-scroll" }, el("table", { class: "data-table commit-table" },
      el("thead", null, el("tr", null,
        el("th", null, S.commit_col_item), el("th", { class: "r" }, S.commit_col_target),
        el("th", { class: "r" }, S.commit_col_delivered), el("th", { class: "r hide-narrow" }, S.commit_col_hangar),
        el("th", { class: "r hide-narrow" }, S.commit_col_planets), el("th", null, S.commit_col_progress),
        el("th", { class: "r" }, S.commit_col_projected), el("th", null, S.commit_col_status))),
      el("tbody", null, items.map((x) => {
        const badge = el("span", { class: `badge ${commitBadge(x.status)}` }, S.commit_status[x.status] ?? x.status ?? "?");
        if (typeof x.have !== "number") {
          return el("tr", null, el("td", null, x.item ?? "?"), el("td", { class: "r num" }, n(x.quantity)), el("td", { colspan: 5 }), el("td", null, badge));
        }
        const share = x.quantity ? x.have / x.quantity : 0;
        const inner = el("span", { class: "fill-bar-in" });
        inner.style.width = `${Math.min(100, Math.max(0, share * 100))}%`; // CSSOM: allowed by the CSP, unlike a style attribute
        return el("tr", null,
          el("td", null, x.item ?? "?"),
          el("td", { class: "r num" }, n(x.quantity)),
          el("td", { class: "r num" }, n(x.delivered + x.in_contract), x.in_contract ? el("div", { class: "when" }, S.commit_open(n(x.in_contract))) : null),
          el("td", { class: "r num hide-narrow" }, n(x.in_hangar)),
          el("td", { class: "r num hide-narrow" }, n(x.on_planets),
            x.on_planets_week_end !== x.on_planets ? el("div", { class: "when" }, S.commit_planets_end(n(x.on_planets_week_end))) : null),
          el("td", null, el("span", { class: `commit-progress ${share >= 1 ? "full" : ""}`.trim(), title: `${n(x.have)} / ${n(x.quantity)}` },
            el("span", { class: "fill-bar", "aria-hidden": "true" }, inner),
            el("span", { class: "num" }, `${Math.floor(share * 100)}%`))),
          el("td", { class: `r num ${x.missing_projected ? "neg" : "pos"}` }, n(x.projected),
            x.missing_projected ? el("div", { class: "when" }, S.commit_missing(n(x.missing_projected))) : null),
          el("td", null, badge));
      })))));

    for (const [source, list] of Object.entries(isObj(cm.not_counted) ? cm.not_counted : {})) {
      if (names(list)) nodes.push(el("div", { class: "job-meta" }, S.commit_not_counted(S.commit_source[source] ?? source, names(list))));
    }
    nodes.push(el("div", { class: "job-meta cost-note" }, S.commit_note));
    const covered = items.filter((x) => COMMIT_COVERED.has(x.status)).length;
    return { nodes, count: items.length ? S.commit_done(covered, items.length) : null };
  });
}

// ---- radar ---------------------------------------------------------------------------

const RADAR_URL = SAMPLE ? "sample-radar.json" : "/api/radar";
const RADAR_STALE_MS = 2 * 60_000;
const radarState = { data: null, error: null, loading: false, at: null };
const radarKills = () => objects(radarState.data?.kills);
/** A kill that deserves red: by a pilot watched by name, or in a character's own system. */
const radarUrgent = (k) => k.priority === true || k.nearest?.jumps === 0;

async function loadRadar() {
  const st = radarState;
  if (st.loading || (st.at && Date.now() - st.at < RADAR_STALE_MS)) return;
  st.loading = true;
  renderRadar();
  try {
    const res = await fetch(RADAR_URL, { cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" } });
    let data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(sectionError(data) ?? S.http_error(res.status));
    if (!isObj(data)) throw new Error("unexpected response");
    if (SAMPLE) {
      const gen = parseMs(data.generated_at);
      if (gen !== null) data = shiftTimes(data, Math.round((Date.now() - gen) / 60_000) * 60_000);
    }
    Object.assign(st, { data, error: null, at: Date.now() });
  } catch (err) {
    console.warn("radar fetch failed:", err);
    Object.assign(st, { error: err?.message ?? String(err), at: null });
  } finally {
    st.loading = false;
    renderRadar();
    renderIntel(); // its watch button reads the watch list
    runTickers(); // character tiles and the tab badge read the radar too
  }
}

/** Keeps the radar fresh while the page is visible; the pi profile has no radar. */
function ensureRadar() {
  if (tabKeys.includes("radar") && document.visibilityState === "visible") void loadRadar();
}

// Watch list editing: the only write besides the login. POST /api/radar/watch saves the list in the config file.
const watchState = { busy: false, error: null };
const watchInput = el("input", { type: "search", class: "market-input", autocomplete: "off", spellcheck: "false", "aria-label": S.radar_watch_input, placeholder: S.radar_watch_placeholder, "data-focus": "watch-input" });
const watchButton = el("button", { type: "button", class: "btn", "data-focus": "watch-add" }, S.radar_watch_add);
const watchForm = el("div", { class: "market-form watch-form" }, watchInput, watchButton);
const addWatch = () => {
  if (watchInput.value.trim()) void editWatch({ add: watchInput.value.trim() }, true);
};
watchInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  e.preventDefault();
  addWatch();
});
watchButton.addEventListener("click", addWatch);

/** `edit`: { add } or { remove }. `typed`: the name came from the input, which is cleared on success. */
async function editWatch(edit, typed = false) {
  if (watchState.busy) return;
  const done = () => {
    renderRadar();
    renderIntel();
  };
  if (SAMPLE) {
    watchState.error = S.radar_watch_sample;
    return done();
  }
  Object.assign(watchState, { busy: true, error: null });
  done();
  try {
    // The CSRF token changes with every server start, so fetch it right before use.
    const { csrf_token } = await loginStatus();
    const res = await fetch("/api/radar/watch", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Eve-Wingman-Csrf": csrf_token },
      body: JSON.stringify(edit),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(sectionError(data) ?? S.http_error(res.status));
    if (typed) watchInput.value = "";
    radarState.at = null; // scan again with the new list
  } catch (err) {
    console.warn("watch list change failed:", err);
    watchState.error = err?.message ?? String(err);
  } finally {
    watchState.busy = false;
    done();
    void loadRadar();
  }
}

function renderRadar() {
  const focused = document.activeElement;
  const focusKey = focused && document.getElementById("radar").contains(focused) ? focused.dataset?.focus : null;
  setSection("radar", S.radar_title, () => {
    const st = radarState;
    const nodes = [];
    if (st.error) nodes.push(errorBox(S.section_error(st.error)));
    const d = st.data;
    if (!isObj(d)) {
      if (!st.error) nodes.push(el("div", { class: "empty" }, S.radar_loading));
      return { nodes };
    }
    if (st.loading) nodes.push(el("div", { class: "job-meta" }, S.radar_refreshing));
    for (const e of Array.isArray(d.errors) ? d.errors : []) nodes.push(errorBox(String(e)));
    const now = Date.now();
    const kills = radarKills().slice().sort((a, b) => Number(radarUrgent(b)) - Number(radarUrgent(a)) || String(b.time).localeCompare(String(a.time)));

    nodes.push(el("h3", { class: "subhead" }, S.radar_positions));
    const positions = objects(d.positions);
    if (!positions.length) nodes.push(el("div", { class: "empty" }, S.radar_no_positions));
    else {
      const cards = el("div", { class: "cards" });
      for (const p of positions) {
        const near = kills.filter((k) => k.nearest?.character === p.character);
        const since = parseMs(p.since);
        cards.append(el("div", { class: `card ${near.some(radarUrgent) ? "bad" : near.length ? "warn" : ""}`.trim() },
          el("div", { class: "card-title" }, el("span", { class: "name" }, charName(p)),
            near.length ? el("span", { class: `badge ${near.some(radarUrgent) ? "badge-red" : "badge-yellow"}` }, S.alert_radar(near.length)) : null),
          el("div", { class: "kv" }, el("span", null, p.system ?? "?"),
            el("span", { class: "num" }, p.known_system === false ? S.radar_unknown_system : since === null ? "" : S.radar_in_since(formatAge(now - since)))),
        ));
      }
      nodes.push(cards);
    }

    const watching = objects(d.watching);
    nodes.push(el("h3", { class: "subhead" }, S.radar_watching));
    if (!watching.length) nodes.push(el("div", { class: "empty" }, S.radar_watching_none));
    else {
      nodes.push(el("div", { class: "radar-watch" },
        watching.map((w) => {
          const remove = el("button", { type: "button", class: "watch-remove", "aria-label": S.radar_watch_remove(w.name ?? "?"), title: S.radar_watch_remove(w.name ?? "?"), "data-focus": `watch-remove-${w.name}` }, "×");
          remove.disabled = watchState.busy;
          remove.addEventListener("click", () => void editWatch({ remove: w.name }));
          return el("span", { class: `badge watch ${w.kind === "character" ? "badge-red" : ""}`.trim(), title: S.intel_kind[w.kind] ?? w.kind ?? null }, w.name ?? "?", remove);
        }),
        el("span", { class: "muted" }, S.radar_reach(d.jumps ?? "?", d.local_kills !== false))));
    }
    watchButton.disabled = watchState.busy;
    nodes.push(watchForm);
    if (watchState.error) nodes.push(errorBox(watchState.error));

    nodes.push(el("h3", { class: "subhead" }, S.radar_kills));
    if (!kills.length) nodes.push(el("div", { class: "empty" }, S.radar_no_kills));
    else {
      nodes.push(el("table", { class: "data-table" },
        el("thead", null, el("tr", null,
          el("th", null, S.radar_col_when), el("th", null, S.radar_col_where), el("th", null, S.radar_col_distance),
          el("th", null, S.radar_col_by), el("th", null, S.radar_col_victim), el("th", { class: "r hide-narrow" }, S.radar_col_value))),
        el("tbody", null, kills.map((k) => {
          const at = parseMs(k.time);
          const watched = Array.isArray(k.watched) ? k.watched : [];
          const jumps = k.nearest?.jumps;
          const link = typeof k.url === "string" && k.url.startsWith("https://zkillboard.com/")
            ? el("a", { href: k.url, target: "_blank", rel: "noopener noreferrer", title: S.radar_open_kill }, k.victim_ship ?? "?")
            : k.victim_ship ?? "?";
          return el("tr", null,
            el("td", null, formatLocalClock(k.time_local), el("div", { class: "when" }, at === null ? "" : S.radar_ago(formatAge(Math.max(0, now - at))))),
            el("td", null, k.system ?? "?", el("div", { class: "when num" }, typeof k.security === "number" ? (k.security + 0).toFixed(1) : "")),
            el("td", null, jumps === 0 ? S.radar_same_system : typeof jumps === "number" ? S.radar_jumps(jumps) : "?",
              el("div", { class: "when" }, k.nearest?.character ?? "")),
            el("td", null,
              k.priority ? el("span", { class: "badge badge-red" }, S.radar_priority) : watched.length ? el("span", { class: "badge badge-yellow" }, S.radar_watched) : null,
              ` ${watched.join(", ") || k.attacker_group || "?"}`,
              el("div", { class: "when" }, S.radar_attackers(Number(k.attackers) || 0))),
            el("td", null, link, k.pod ? el("span", { class: "badge" }, S.radar_pod) : null, el("div", { class: "when" }, k.victim_group ?? "")),
            el("td", { class: "r num hide-narrow", title: typeof k.value === "number" ? formatIsk(k.value) : null }, typeof k.value === "number" ? iskShort(k.value) : "?"));
        })),
      ));
    }
    nodes.push(el("div", { class: "job-meta cost-note" }, S.radar_note));
    return { nodes, count: typeof d.minutes === "number" ? S.radar_window(d.minutes) : null };
  });
  if (focusKey) document.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// ---- intel lookup ----------------------------------------------------------------------
// Has its own endpoint: zKillboard is asked only when a name is looked up.

const intelState = { data: null, error: null, loading: false, seq: 0 };
const intelInput = el("input", { type: "search", class: "market-input intel-input", autocomplete: "off", spellcheck: "false", "aria-label": S.intel_input, placeholder: S.intel_placeholder, "data-focus": "intel-input" });
const intelEntityButton = el("button", { type: "button", class: "btn btn-primary", "data-focus": "intel-entity" }, S.intel_entity);
const intelSystemButton = el("button", { type: "button", class: "btn", "data-focus": "intel-system" }, S.intel_system);
const intelForm = el("div", { class: "market-form" }, intelInput, intelEntityButton, intelSystemButton);
intelInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  e.preventDefault();
  void loadIntel("entity");
});
intelEntityButton.addEventListener("click", () => void loadIntel("entity"));
intelSystemButton.addEventListener("click", () => void loadIntel("system"));

/** Looks up the typed name, or `name` (a clicked system or group). */
async function loadIntel(kind, name) {
  if (name !== undefined) intelInput.value = name;
  const q = intelInput.value.trim();
  if (!q) return;
  const st = intelState;
  const seq = ++st.seq;
  Object.assign(st, { loading: true, error: null });
  renderIntel();
  try {
    const url = SAMPLE ? "sample-intel.json" : `/api/intel?kind=${kind}&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, { cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" } });
    let data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(sectionError(data) ?? S.http_error(res.status));
    if (SAMPLE) {
      data = data?.[kind];
      const gen = parseMs(data?.generated_at);
      if (gen !== null) data = shiftTimes(data, Math.round((Date.now() - gen) / 60_000) * 60_000);
    }
    if (!isObj(data)) throw new Error("unexpected response");
    if (seq === st.seq) Object.assign(st, { data, error: null });
  } catch (err) {
    console.warn("intel lookup failed:", err);
    if (seq === st.seq) st.error = err?.message ?? String(err);
  } finally {
    if (seq === st.seq) {
      st.loading = false;
      renderIntel();
    }
  }
}

const secText = (s) => (typeof s === "number" ? (s + 0).toFixed(1) : "");
const zkbLink = (url, text) =>
  typeof url === "string" && url.startsWith("https://zkillboard.com/")
    ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer", title: S.intel_open_zkb }, text)
    : text;
const lookupButton = (kind, name) => {
  const b = el("button", { type: "button", class: "linkish" }, name);
  b.addEventListener("click", () => void loadIntel(kind, name));
  return b;
};

/** A titled list of { [key], count } rows; `kind` makes each name a lookup. */
function intelList(title, rows, key, kind) {
  const list = objects(rows).filter((r) => typeof r[key] === "string");
  if (!list.length) return null;
  return el("div", { class: "intel-list" },
    el("h4", null, title),
    el("ul", null, list.map((r) => el("li", null,
      el("span", null, kind ? lookupButton(kind, r[key]) : r[key], typeof r.security === "number" ? el("span", { class: "muted num" }, ` ${secText(r.security)}`) : null),
      typeof r.count === "number" ? el("span", { class: "muted num" }, qtyFmt.format(r.count)) : null))));
}

const intelStat = (label, value, cls, title) =>
  el("div", { class: `stat ${cls ?? ""}`.trim(), title: title ?? null }, el("div", { class: "stat-label" }, label), el("div", { class: "stat-value num" }, value));
const countText = (x) => (typeof x === "number" ? qtyFmt.format(x) : S.unknown);
const iskStat = (label, x, cls) => intelStat(label, typeof x === "number" ? `${iskShort(x)} ISK` : S.unknown, cls, typeof x === "number" ? formatIsk(x) : null);
const killValue = (k) => el("td", { class: "r num hide-narrow", title: typeof k.value === "number" ? formatIsk(k.value) : null }, typeof k.value === "number" ? iskShort(k.value) : "?");

function intelEntity(d) {
  const p = isObj(d.profile) ? d.profile : {};
  const t = isObj(d.totals) ? d.totals : null;
  const k = isObj(d.kills) ? d.kills : {};
  const l = isObj(d.losses) ? d.losses : {};
  const pilot = d.kind === "character";
  const watched = objects(radarState.data?.watching).some((w) => String(w.name).toLowerCase() === String(d.name).toLowerCase());
  const watch = el("button", { type: "button", class: "btn", "data-focus": "intel-watch" }, watched ? S.intel_watched : S.intel_watch);
  watch.disabled = watched || watchState.busy;
  watch.addEventListener("click", () => void editWatch({ add: d.name }));
  const meta = [
    S.intel_kind[d.kind] ?? d.kind, p.ticker ? `[${p.ticker}]` : null, p.corporation, p.alliance,
    typeof p.member_count === "number" ? S.intel_members(qtyFmt.format(p.member_count)) : null,
    typeof p.security_status === "number" ? S.intel_sec_status(p.security_status.toFixed(1)) : null,
  ].filter(Boolean).join(" · ");
  const nodes = [
    el("div", { class: "intel-head" },
      el("div", null, el("strong", { class: "intel-name" }, zkbLink(d.zkillboard_url, d.name ?? "?")), el("div", { class: "when" }, meta)),
      watch),
  ];
  if (watchState.error) nodes.push(errorBox(watchState.error));
  if (t) {
    nodes.push(el("div", { class: "stats stats-6" },
      intelStat(S.intel_destroyed, countText(t.ships_destroyed)), intelStat(S.intel_lost, countText(t.ships_lost)),
      iskStat(S.intel_isk_destroyed, t.isk_destroyed, "pos"), iskStat(S.intel_isk_lost, t.isk_lost, "neg"),
      intelStat(S.intel_solo, countText(t.solo_kills)),
      intelStat(S.intel_danger, typeof t.danger_ratio === "number" ? `${t.danger_ratio}%` : S.unknown, t.danger_ratio >= 50 ? "neg" : "")));
  }
  const lists = [
    intelList(S.intel_active_in, k.top_systems, "system", "system"),
    pilot ? intelList(S.intel_ships_used, k.ships_used, "ship") : null,
    intelList(S.intel_flies_with, k.flies_with, "group", "entity"),
    intelList(S.intel_victims, k.victim_ships, "ship"),
    intelList(S.intel_killed_by, l.killed_by, "group", "entity"),
    intelList(S.intel_ships_lost, l.ships_lost, "ship"),
  ].filter(Boolean);
  if (lists.length) nodes.push(el("div", { class: "intel-lists" }, lists));

  const recent = objects(k.recent);
  nodes.push(el("h3", { class: "subhead" }, S.intel_recent));
  if (!recent.length) nodes.push(el("div", { class: "empty" }, S.intel_no_kills));
  else {
    nodes.push(el("div", { class: "table-scroll" }, el("table", { class: "data-table" },
      el("thead", null, el("tr", null,
        el("th", null, S.intel_col_when), el("th", null, S.intel_col_where), el("th", null, S.intel_col_victim),
        pilot ? el("th", { class: "hide-narrow" }, S.intel_col_ship) : null,
        el("th", { class: "r" }, S.intel_col_pilots), el("th", { class: "r hide-narrow" }, S.intel_col_value))),
      el("tbody", null, recent.map((x) => el("tr", null,
        el("td", null, formatLocal(x.time_local)),
        el("td", null, typeof x.system === "string" ? lookupButton("system", x.system) : "?", el("span", { class: "muted num" }, ` ${secText(x.security)}`)),
        el("td", null, zkbLink(x.url, x.victim_ship ?? "?"), el("div", { class: "when" }, x.victim_group ?? "")),
        pilot ? el("td", { class: "hide-narrow" }, x.ship_used ?? S.unknown) : null,
        el("td", { class: "r num" }, countText(x.attackers)),
        killValue(x)))))));
  }
  return nodes;
}

function intelSystem(d) {
  const h = isObj(d.last_hour) ? d.last_hour : {};
  const k = isObj(d.kills) ? d.kills : {};
  const meta = [d.region, S.intel_band[d.band] ?? d.band].filter(Boolean).join(" · ");
  const nodes = [
    el("div", { class: "intel-head" },
      el("div", null,
        el("strong", { class: "intel-name" }, zkbLink(d.zkillboard_url, d.system ?? "?"), el("span", { class: "muted num" }, ` ${secText(d.security)}`)),
        d.dead_end ? el("span", { class: "badge badge-yellow" }, S.intel_dead_end) : null,
        el("div", { class: "when" }, meta))),
    el("h3", { class: "subhead" }, S.intel_last_hour),
    el("div", { class: "stats" },
      intelStat(S.intel_ship_kills, countText(h.ship_kills), h.ship_kills ? "neg" : ""), intelStat(S.intel_pod_kills, countText(h.pod_kills), h.pod_kills ? "neg" : ""),
      intelStat(S.intel_npc_kills, countText(h.npc_kills)), intelStat(S.intel_jumps, countText(h.ship_jumps))),
    el("h3", { class: "subhead" }, S.intel_player_kills),
    el("div", { class: "stats stats-3" },
      intelStat(S.intel_24h, countText(k.player_kills_24h), k.player_kills_24h ? "neg" : ""),
      intelStat(S.intel_7d, countText(k.player_kills_7d)), intelStat(S.intel_30d, countText(k.player_kills_30d))),
  ];
  const lists = [
    intelList(S.intel_gates, d.gates, "system", "system"),
    intelList(S.intel_top_attackers, k.top_attacker_groups_30d, "group", "entity"),
    intelList(S.intel_victim_ships, k.victim_ships_30d, "ship"),
  ].filter(Boolean);
  if (lists.length) nodes.push(el("div", { class: "intel-lists" }, lists));

  const recent = objects(k.recent);
  nodes.push(el("h3", { class: "subhead" }, S.intel_recent));
  if (!recent.length) nodes.push(el("div", { class: "empty" }, S.intel_no_kills));
  else {
    nodes.push(el("div", { class: "table-scroll" }, el("table", { class: "data-table" },
      el("thead", null, el("tr", null,
        el("th", null, S.intel_col_when), el("th", null, S.intel_col_victim), el("th", null, S.intel_col_by),
        el("th", { class: "r" }, S.intel_col_pilots), el("th", { class: "r hide-narrow" }, S.intel_col_value))),
      el("tbody", null, recent.map((x) => {
        const by = objects(x.attacker_groups).filter((g) => typeof g.group === "string");
        return el("tr", null,
          el("td", null, formatLocal(x.time_local)),
          el("td", null, zkbLink(x.url, x.victim_ship ?? "?"), el("div", { class: "when" }, x.victim_group ?? "")),
          el("td", null,
            x.by_npcs ? el("span", { class: "badge" }, S.intel_npc) : null,
            x.internal ? el("span", { class: "badge" }, S.intel_internal) : null,
            by.flatMap((g, i) => [i ? ", " : null, lookupButton("entity", g.group)])),
          el("td", { class: "r num" }, countText(x.attackers)),
          killValue(x));
      })))));
  }
  return nodes;
}

function renderIntel() {
  const focused = document.activeElement;
  const focusKey = focused && document.getElementById("intel").contains(focused) ? focused.dataset?.focus : null;
  setSection("intel", S.intel_title, () => {
    const st = intelState;
    intelEntityButton.disabled = intelSystemButton.disabled = st.loading;
    const nodes = [intelForm];
    if (SAMPLE) nodes.push(el("div", { class: "job-meta" }, S.intel_sample));
    if (st.error) nodes.push(errorBox(S.section_error(st.error)));
    if (st.loading) nodes.push(el("div", { class: "empty" }, S.intel_loading));
    const d = st.data;
    if (!isObj(d)) {
      if (!st.loading && !st.error) nodes.push(el("div", { class: "job-meta" }, S.intel_hint));
      return { nodes };
    }
    nodes.push(...(d.lookup === "system" ? intelSystem(d) : intelEntity(d)));
    nodes.push(el("div", { class: "job-meta cost-note" }, S.intel_note));
    return { nodes };
  });
  if (focusKey) document.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// ---- in-game notifications and own losses ----------------------------------------------

const NOTIF_TIMERS = ["reinforce_exit_time", "timer_end_time", "ready_time", "auto_time", "start_time", "decloak_time"];
const DAY_MS = 86_400_000;
const notifAttention = (nt) => objects(nt?.attention);
/** Red while it is fresh or one of its timers is still running. */
const notifUrgent = (n, now) => n.level === "critical"
  && (now - (parseMs(n.timestamp) ?? 0) < DAY_MS || NOTIF_TIMERS.some((k) => (parseMs(n.details?.[k]) ?? 0) > now));
const notifFor = (nt, name) => notifAttention(nt).filter((n) => Array.isArray(n.characters) && n.characters.includes(name));
const pct = (x) => `${Math.round(x)}%`;

function notificationCard(n) {
  const d = isObj(n.details) ? n.details : {};
  const at = parseMs(n.timestamp);
  const card = el("div", { class: "card" });
  const badge = el("span", { class: "badge" }, S.notif_category[n.category] ?? n.category ?? "");
  card.append(el("div", { class: "card-title" },
    el("span", { class: "name" }, S.notif_titles[n.type] ?? n.title ?? n.type ?? "?"), badge));
  const where = [d.system, d.structure ?? d.planet ?? d.moon, d.structure_type ?? d.type].filter(Boolean).join(" · ");
  if (where) card.append(el("div", null, where));
  const who = [d.aggressor ?? d.pilot ?? d.started_by ?? d.new_ceo, d.aggressor_corporation ?? d.corporation, d.aggressor_alliance ?? d.alliance].filter(Boolean).join(" · ");
  if (d.declared_by || d.against) card.append(el("div", { class: "kv" }, el("span", null, S.notif_category.war), el("span", null, S.notif_war(d.declared_by ?? "?", d.against ?? "?"))));
  else if (who) card.append(el("div", { class: "kv" }, el("span", null, S.notif_by), el("span", null, who)));
  const hp = ["shield_percent", "armor_percent", "hull_percent"].map((k) => (typeof d[k] === "number" ? pct(d[k]) : null));
  if (hp.every(Boolean)) card.append(el("div", { class: "when num" }, S.notif_health(...hp)));
  else if (hp[0]) card.append(el("div", { class: "when num" }, S.notif_shield(hp[0])));
  const timers = [];
  for (const k of NOTIF_TIMERS) {
    const end = parseMs(d[k]);
    if (end === null) continue;
    const value = el("span", { class: "num", title: formatLocal(d[`${k}_local`]) });
    card.append(el("div", { class: "kv" }, el("span", null, S.notif_timer[k]), value));
    timers.push({ end, value });
  }
  if (typeof d.application_text === "string") card.append(el("div", { class: "job-meta" }, `“${d.application_text}”`));
  const ago = el("span");
  card.append(el("div", { class: "when" }, formatLocal(n.timestamp_local), " · ", ago, " · ", (Array.isArray(n.characters) ? n.characters : []).join(", ")));
  addTicker((t) => {
    const urgent = notifUrgent(n, t);
    card.className = `card ${urgent ? "bad" : n.level === "info" ? "" : "warn"}`.trim();
    badge.className = `badge ${urgent ? "badge-red" : "badge-yellow"}`;
    ago.textContent = at === null ? "" : S.notif_ago(formatAge(Math.max(0, t - at)));
    for (const { end, value } of timers) {
      value.textContent = end > t ? formatDuration(end - t) : S.notif_passed;
      value.className = `num ${end > t ? urgencyText(end - t) : "muted"}`.trim();
    }
  });
  return card;
}

function renderNotifications(nt) {
  setSection("notifications", S.notif_title, () => {
    const err = sectionError(nt);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(nt);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    const now = Date.now();
    const nodes = [];
    const cards = el("div", { class: "cards notif-cards" });
    for (const c of objects(chars)) if (typeof c.error === "string") cards.append(errorCard(c));
    const attention = notifAttention(nt).slice().sort((a, b) => Number(notifUrgent(b, now)) - Number(notifUrgent(a, now)) || String(b.timestamp).localeCompare(String(a.timestamp)));
    for (const n of attention) cards.append(notificationCard(n));
    if (cards.children.length) nodes.push(cards);
    if (!attention.length) nodes.push(el("div", { class: "empty" }, S.notif_none));

    const others = objects(chars).flatMap((c) => objects(c.notifications).map((n) => ({ ...n, character: charName(c) })))
      .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
    if (others.length) {
      const more = el("details", { class: "card bp-card" });
      more.open = notifOthersOpen;
      more.addEventListener("toggle", () => (notifOthersOpen = more.open));
      more.append(el("summary", { class: "card-title", "data-focus": "notif-others" }, el("span", { class: "name muted" }, S.notif_other(others.length))));
      for (const n of others) {
        more.append(el("div", { class: "job" },
          el("div", { class: "job-top" }, el("span", null, S.notif_titles[n.type] ?? n.title ?? n.type ?? "?"), el("span", { class: "when" }, formatLocal(n.timestamp_local))),
          el("div", { class: "job-meta" }, [n.character, n.sender, isObj(n.details) ? n.details.system : null].filter(Boolean).join(" · "))));
      }
      nodes.push(more);
    }
    nodes.push(el("div", { class: "job-meta cost-note" }, S.notif_note));
    const window = typeof nt.days === "number" ? S.notif_window(nt.days) : null;
    return { nodes, count: attention.length ? `${S.notif_count(attention.length)} · ${window ?? ""}`.replace(/ · $/, "") : window };
  });
}
let notifOthersOpen = false;

const lossRows = (ls) => charsOf(ls).flatMap((c) => objects(c.killmails).map((k) => ({ ...k, character: charName(c) })))
  .sort((a, b) => String(b.time).localeCompare(String(a.time)));
const recentLosses = (ls, name, now) => objects(ofChar(ls, name)?.killmails).filter((k) => now - (parseMs(k.time) ?? 0) < DAY_MS).length;
const openLosses = new Set();

function renderLosses(ls) {
  setSection("losses", S.losses_title, () => {
    const err = sectionError(ls);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    const chars = characterList(ls);
    if (!chars) return { nodes: [errorBox(S.section_error("missing"))] };
    const cards = el("div", { class: "cards" });
    for (const c of objects(chars)) if (typeof c.error === "string") cards.append(errorCard(c));
    const rows = lossRows(ls);
    let total = 0;
    for (const k of rows) {
      const value = typeof k.estimated_value === "number" ? k.estimated_value : null;
      total += value ?? 0;
      const at = parseMs(k.time);
      const ago = el("span", { class: "when" });
      addTicker((now) => (ago.textContent = at === null ? "" : S.notif_ago(formatAge(Math.max(0, now - at)))));
      const details = el("details", { class: "card bp-card warn" });
      details.open = openLosses.has(k.killmail_id);
      details.addEventListener("toggle", () => (details.open ? openLosses.add(k.killmail_id) : openLosses.delete(k.killmail_id)));
      details.append(el("summary", { class: "card-title", "data-focus": `loss-${k.killmail_id}` },
        el("span", { class: "name" }, k.ship ?? "?", el("span", { class: "muted" }, ` · ${k.character}`)),
        el("span", { class: "num neg", title: value === null ? null : formatIsk(value) }, value === null ? "?" : `${iskShort(value)} ISK`)));
      details.append(el("div", { class: "when" }, [k.system, secText(k.security), formatLocal(k.time_local)].filter(Boolean).join(" · "), " · ", ago));
      const fb = isObj(k.final_blow) ? k.final_blow : {};
      details.append(el("div", { class: "kv" }, el("span", null, S.losses_final_blow),
        el("span", null, [fb.pilot, fb.ship, fb.group].filter(Boolean).join(" · ") || "?", ` (${S.losses_attackers(Number(k.attackers) || 0)})`)));
      if (typeof k.ship_value === "number") {
        details.append(el("div", { class: "kv" }, el("span", null, S.losses_hull), el("span", { class: "num" }, formatIsk(k.ship_value))));
      }
      if (typeof k.dropped_value === "number" && k.dropped_value > 0) {
        details.append(el("div", { class: "kv" }, el("span", null, S.losses_dropped), el("span", { class: "num" }, formatIsk(k.dropped_value))));
      }
      const groups = { ...(isObj(k.fitted) ? k.fitted : {}), drones: k.drones, implants: k.implants, cargo: k.cargo };
      for (const [slot, label] of Object.entries(S.losses_slot)) {
        const items = objects(groups[slot]);
        if (!items.length) continue;
        details.append(el("div", { class: "when clone-head" }, label));
        for (const i of items) {
          details.append(el("div", { class: "kv" },
            el("span", null, i.item ?? "?"),
            el("span", { class: "num" }, i.quantity > 1 ? `× ${qtyFmt.format(i.quantity)}` : "", i.dropped ? el("span", { class: "muted" }, ` ${S.losses_dropped_qty(qtyFmt.format(i.dropped))}`) : null)));
        }
      }
      if (Array.isArray(k.unpriced) && k.unpriced.length) details.append(el("div", { class: "job-meta" }, `${S.losses_unpriced}: ${k.unpriced.join(", ")}`));
      if (typeof k.url === "string" && k.url.startsWith("https://zkillboard.com/")) details.append(el("div", null, zkbLink(k.url, S.radar_open_kill)));
      cards.append(details);
    }
    const nodes = [];
    if (cards.children.length) nodes.push(cards);
    if (!rows.length) nodes.push(el("div", { class: "empty" }, S.losses_none));
    nodes.push(el("div", { class: "job-meta cost-note" }, S.losses_note));
    const window = typeof ls.days === "number" ? S.losses_window(ls.days) : null;
    return { nodes, count: rows.length ? `${S.losses_total(iskShort(total))} · ${window ?? ""}`.replace(/ · $/, "") : window };
  });
}

// ---- tabs ----------------------------------------------------------------------------

const TABS = { pi: S.tab_pi, characters: S.tab_characters, market: S.tab_market, radar: S.tab_radar };
const TAB_KEYS = Object.keys(TABS);
const tabButton = (key) => document.getElementById(`tab-${key}`);

/** The pi profile has only PI data, so its page has only the PI tab. */
let tabKeys = TAB_KEYS;
let currentTab = null;
const tabScroll = {}; // scroll position of each tab that was left

/** The tab named by the URL hash ("#/characters"); PI when there is none. */
function tabFromHash() {
  const key = location.hash.replace(/^#\//, "");
  return tabKeys.includes(key) ? key : "pi";
}

function showTab(key) {
  if (key === currentTab) return;
  const strip = $("#strip");
  // First visit: keep the tab bar where it is instead of jumping to the top of the page.
  const target = tabScroll[key] ?? Math.min(window.scrollY, strip.offsetTop + strip.offsetHeight);
  if (currentTab) tabScroll[currentTab] = window.scrollY;
  const first = currentTab === null;
  currentTab = key;
  for (const k of TAB_KEYS) {
    const selected = k === key;
    document.getElementById(`panel-${k}`).hidden = !selected;
    tabButton(k).setAttribute("aria-selected", String(selected));
    tabButton(k).tabIndex = selected ? 0 : -1;
  }
  if (!first) window.scrollTo(0, target);
}

function setProfile(profile) {
  tabKeys = profile === "pi" ? ["pi"] : TAB_KEYS;
  $("#tabs").hidden = tabKeys.length === 1;
  showTab(tabFromHash());
}

function selectTab(key) {
  history.replaceState(null, "", `#/${key}`);
  showTab(key);
  ensureCost();
  ensureRadar();
}

function initTabs() {
  const bar = $("#tabs");
  bar.setAttribute("aria-label", S.tabs_label);
  for (const key of TAB_KEYS) {
    const b = el("button", { type: "button", role: "tab", id: `tab-${key}`, class: "tab", "aria-controls": `panel-${key}` },
      TABS[key], el("span", { class: "tab-badge", hidden: "" }));
    b.addEventListener("click", () => selectTab(key));
    bar.append(b);
  }
  bar.addEventListener("keydown", (e) => {
    const i = tabKeys.indexOf(currentTab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabKeys.length - 1 }[e.key];
    if (next === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    const key = tabKeys[(next + tabKeys.length) % tabKeys.length];
    selectTab(key);
    tabButton(key).focus({ preventScroll: true });
  });
  window.addEventListener("hashchange", () => {
    showTab(tabFromHash());
    ensureCost();
  });
  showTab(tabFromHash());
}

// ---- character strip and tab badges ---------------------------------------------------

const SECTION_TAB = { pi: "pi", pi_storage: "pi", pi_forecast: "pi", skill_queue: "characters", industry: "characters", mining: "characters", blueprints: "characters", clones: "characters", notifications: "radar", losses: "radar", wallet: "market", wallet_activity: "market", wallet_income: "market", orders: "market", contracts: "market" };
const charsOf = (section) => objects(characterList(section));
const ofChar = (section, name) => charsOf(section).find((c) => charName(c) === name);
/** Characters a section could not be loaded for. */
const failedIn = (section) => [...objects(section?.errors), ...charsOf(section).filter((c) => typeof c.error === "string")].map(charName);
const queueState = (q) => (!q || typeof q.error === "string" ? "" : q.empty || !q.current ? "empty" : q.paused ? "paused" : "");
/** Mirrors industryJobs(): an "active" job past end_date is ready. */
const jobReady = (j, now) => j.ready === true || j.status === "ready" || (j.status === "active" && parseMs(j.end_date) !== null && parseMs(j.end_date) <= now);

/** What needs attention for one character: [color, text, action] per chip. */
function characterAlerts(data, colonies, name, now) {
  const mine = colonies.filter((c) => c.char === name);
  const expired = mine.flatMap((c) => c.extractors).filter((x) => x.end !== null && x.end <= now).length;
  const soon = mine.flatMap((c) => c.extractors).filter((x) => x.end !== null && x.end > now && x.end - now < RED_BELOW_MS).length;
  const stopped = mine.filter((c) => c.stopped).length;
  const full = mine.flatMap((c) => c.storage).filter((x) => x.fill >= FILL_RED || (x.fullAt !== null && x.fullAt - now < RED_BELOW_MS)).length;
  const queue = queueState(ofChar(data.skill_queue, name));
  const ready = objects(ofChar(data.industry, name)?.jobs).filter((j) => jobReady(j, now)).length;
  const missing = ofChar(data.logins, name)?.missing_scopes?.length ?? 0;
  const nearKills = tabKeys.includes("radar") ? radarKills().filter((k) => k.nearest?.character === name) : [];
  const nearPriority = nearKills.some((k) => k.priority === true);
  const nearOther = nearKills.filter((k) => k.priority !== true);
  const toAccept = objects(ofChar(data.contracts, name)?.contracts).filter((k) => contractToAccept(k, now)).length;
  const outbid = outbidOrders(data.orders, name);
  const failed = Object.keys(SECTION_TAB).find((s) => failedIn(data[s]).includes(name));
  const notes = notifFor(data.notifications, name);
  const lost = recentLosses(data.losses, name, now);
  return [
    notes.length && [notes.some((n) => notifUrgent(n, now)) ? "red" : "yellow", S.alert_notifications(notes.length), "radar"],
    lost && ["yellow", S.alert_losses(lost), "radar"],
    nearPriority && ["red", S.alert_radar_priority, "radar"],
    nearOther.length && [nearOther.some(radarUrgent) ? "red" : "yellow", S.alert_radar(nearOther.length), "radar"],
    expired && ["red", S.alert_expired(expired), "pi"],
    soon && ["red", S.alert_soon(soon), "pi"],
    stopped && ["red", S.alert_stopped(stopped), "pi"],
    full && ["red", S.alert_full(full), "pi-fill"],
    queue === "empty" && ["red", S.alert_queue_empty, "characters"],
    queue === "paused" && ["yellow", S.alert_queue_paused, "characters"],
    ready && ["green", S.alert_ready(ready), "characters"],
    toAccept && ["yellow", S.alert_contracts(toAccept), "market"],
    outbid && ["yellow", S.alert_orders(outbid), "market"],
    missing && ["yellow", S.alert_permissions, "logins"],
    failed && ["yellow", S.alert_error, SECTION_TAB[failed]],
  ].filter(Boolean);
}

function followAlert(action) {
  if (action === "logins") {
    const panel = document.getElementById("logins");
    panel.open = true;
    panel.querySelector("summary").focus();
    return;
  }
  if (currentTab === "pi" || action.startsWith("pi")) setSort(action === "pi-fill" ? "fill" : "time");
  selectTab(action === "pi-fill" ? "pi" : action);
  const strip = $("#strip");
  window.scrollTo(0, strip.offsetTop + strip.offsetHeight);
}

function renderStrip(data, colonies) {
  const lists = [data.logins, data.skill_queue, data.industry, data.wallet, data.wallet_activity, data.clones].flatMap(charsOf);
  const names = [...new Set([...lists.map(charName), ...failedIn(data.pi), ...colonies.map((c) => c.char)])];
  const tiles = names.map((name) => {
    const mine = colonies.filter((c) => c.char === name);
    const time = el("span");
    const where = el("span", { class: "tile-where" });
    const chips = el("div", { class: "tile-chips" });
    const tile = el("article", null,
      el("div", { class: "tile-name" }, name),
      el("div", { class: "tile-main" }, time, where),
      chips);
    let shown = null;
    addTicker((now) => {
      const next = mine
        .flatMap((c) => c.extractors.map((x) => ({ end: x.end, planet: c.planet })))
        .filter((x) => x.end !== null && x.end > now)
        .sort((a, b) => a.end - b.end)[0];
      const left = next ? next.end - now : Infinity;
      const lvl = urgencyClass(left);
      time.className = `tile-time num ${lvl}`.trim();
      time.textContent = next ? formatDuration(left) : S.none;
      where.textContent = next ? next.planet : listError(data.pi, name) !== null ? S.tile_unknown : mine.length ? S.tile_no_extractor : S.tile_no_planets;
      const alerts = characterAlerts(data, colonies, name, now);
      const worst = mine.some((c) => colonyLevel(c, now) === "lvl-red") || alerts.some(([color]) => color === "red")
        ? "lvl-red"
        : lvl || (alerts.some(([color]) => color === "yellow") ? "lvl-yellow" : "");
      tile.className = `tile ${worst}`.trim();
      // Rebuilt only when something changed, so a focused chip keeps its focus.
      const signature = JSON.stringify(alerts);
      if (signature === shown) return;
      shown = signature;
      chips.replaceChildren(...(alerts.length
        ? alerts.map(([color, text, action]) => {
          const b = el("button", { type: "button", class: `badge badge-${color}`, "data-focus": `alert-${name}-${text.replace(/\d+ /, "")}` }, text);
          b.addEventListener("click", () => followAlert(action));
          return b;
        })
        : [el("span", { class: "muted" }, S.tile_clear)]));
    });
    return tile;
  });
  const strip = $("#strip");
  strip.hidden = !tiles.length;
  strip.replaceChildren(...tiles);

  addTicker((now) => {
    const counts = {
      pi: colonies.filter((c) => colonyLevel(c, now) === "lvl-red").length,
      characters: charsOf(data.skill_queue).filter((q) => queueState(q)).length
        + charsOf(data.industry).flatMap((c) => objects(c.jobs)).filter((j) => jobReady(j, now)).length,
      market: new Set(charsOf(data.contracts).flatMap((c) => objects(c.contracts)).filter((k) => contractToAccept(k, now)).map((k) => k.contract_id)).size
        + charsOf(data.orders).flatMap((c) => objects(c.orders)).filter((o) => o.outbid === true).length,
      radar: radarKills().length + notifAttention(data.notifications).length,
    };
    const failed = { pi: new Set(), characters: new Set(), market: new Set(), radar: new Set(radarState.error ? ["section:radar"] : []) };
    for (const [section, tab] of Object.entries(SECTION_TAB)) {
      if (!isObj(data[section]) || sectionError(data[section]) !== null) failed[tab].add(`section:${section}`);
      for (const name of failedIn(data[section])) failed[tab].add(name);
    }
    for (const key of tabKeys) {
      const n = counts[key] + failed[key].size;
      const badge = tabButton(key).querySelector(".tab-badge");
      badge.hidden = n === 0;
      const red = (key === "pi" && counts.pi) || (key === "radar" && (radarKills().some(radarUrgent) || notifAttention(data.notifications).some((n) => notifUrgent(n, now))));
      badge.className = `tab-badge ${red ? "tab-badge-red" : ""}`.trim();
      badge.replaceChildren(el("span", { "aria-hidden": "true" }, n), el("span", { class: "sr-only" }, ` (${S.tab_alerts(n)})`));
    }
  });
}

// ---- loading ------------------------------------------------------------------------

let lastData = null;
let lastLoadedAt = null; // browser time of the last successful fetch
let loading = false;
let reloadWanted = false; // a login finished during a fetch, which may carry older data

function renderLastUpdated(now = Date.now()) {
  const node = $("#last-updated");
  if (!lastData) {
    node.textContent = S.never_updated;
    return;
  }
  const clock = formatLocalClock(lastData.generated_at_local) || new Date(lastLoadedAt).toLocaleTimeString();
  const gen = parseMs(lastData.generated_at) ?? lastLoadedAt;
  const age = now - gen;
  node.textContent = S.updated(clock, age < 60_000 ? S.just_now : S.ago(formatDuration(age)));
  node.title = lastData.generated_at_local ?? "";
}

function render(data) {
  tickers = [];
  const focusKey = document.activeElement?.dataset?.focus;
  const colonies = buildColonies(data.pi, data.pi_storage, data.pi_forecast);
  setProfile(data.profile);
  const sections = [
    () => renderWelcome(data.logins),
    () => renderLogins(data.logins),
    () => renderPi(data.pi, data.pi_storage, data.pi_forecast, colonies),
    () => renderCommitment(data.pi_commitment),
    ...(tabKeys.length === 1 ? [] : [
      () => renderSkills(data.skill_queue),
      () => renderIndustry(data.industry),
      () => renderMining(data.mining),
      () => renderBlueprints(data.blueprints),
      () => renderBlueprintCost(),
      () => renderWallet(data.wallet),
      () => renderClones(data.clones),
      () => renderMarket(),
      () => renderTrading(data.wallet_activity),
      () => renderIncome(data.wallet_income),
      () => renderOrders(data.orders),
      () => renderContracts(data.contracts),
      () => renderNotifications(data.notifications),
      () => renderLosses(data.losses),
      () => renderRadar(),
      () => renderIntel(),
    ]),
  ];
  for (const s of sections) s(); // each section catches its own errors
  ensureCost();
  ensureRadar();
  renderStrip(data, colonies);
  // The rebuilt controls replace the focused one; put the focus back on its successor.
  if (focusKey) document.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  $("#footer").textContent = (DEMO ? S.footer_demo : S.footer)(data.timezone ?? "?");
  renderLastUpdated();
}

function showBanner(msg) {
  const b = $("#banner");
  b.hidden = !msg;
  b.textContent = msg ?? "";
}

async function load({ force = false } = {}) {
  if (loading) {
    reloadWanted ||= force;
    return;
  }
  loading = true;
  const btn = $("#refresh");
  btn.disabled = true;
  btn.textContent = S.refreshing;
  try {
    const res = await fetch(DATA_URL, { cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(S.http_error(res.status));
    let data = await res.json();
    if (!isObj(data)) throw new Error("unexpected response");
    if (SAMPLE) {
      const gen = parseMs(data.generated_at);
      if (gen !== null) data = shiftTimes(data, Math.round((Date.now() - gen) / 60_000) * 60_000);
    }
    lastData = data;
    lastLoadedAt = Date.now();
    showBanner(null);
    render(data);
  } catch (err) {
    console.warn("dashboard fetch failed:", err);
    showBanner(S.fetch_failed(err?.message ?? String(err)));
    renderLastUpdated();
  } finally {
    loading = false;
    btn.disabled = false;
    btn.textContent = S.refresh;
  }
  if (reloadWanted) {
    reloadWanted = false;
    await load();
  }
}

// ---- login --------------------------------------------------------------------------

let loginBusy = false;

/** `kind`: "info" | "good" | "warn" | "bad". */
function showLoginNotice(kind, ...lines) {
  const n = $("#login-notice");
  n.className = kind === "bad" ? "banner" : `banner banner-${kind}`;
  n.replaceChildren(...lines.filter(Boolean).map((l) => el("p", null, l)));
  n.hidden = false;
}

function setLoginBusy(busy) {
  loginBusy = busy;
  $("#login").textContent = busy ? S.login_reopen : S.login;
  for (const b of document.querySelectorAll(".login-again")) b.disabled = busy;
}

async function loginStatus() {
  const res = await fetch("/api/login/status", { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) throw new Error(S.http_error(res.status));
  return res.json();
}

function showLoginPending(st) {
  showLoginNotice("info",
    st.joined ? S.login_joined : null,
    [S.login_pending, st.requested ? S.login_pending_for(st.requested.name) : null].filter(Boolean).join(" "),
    lastData?.profile === "pi" ? S.login_pi_note : null,
    S.login_pending_hint);
}

function showLoginResult(st) {
  if (st.state === "error") {
    showLoginNotice("bad", S.login_failed(S.login_errors[st.error] ?? S.login_errors.failed));
    return;
  }
  const name = st.character?.name ?? "?";
  const missing = Array.isArray(st.missing_scopes) && st.missing_scopes.length ? S.login_still_missing(st.missing_scopes.join(", ")) : null;
  showLoginNotice(missing || st.mismatch ? "warn" : "good",
    st.mismatch ? S.login_mismatch(name, st.requested?.name ?? "?") : S.login_success(name),
    missing);
}

let watching = null; // attempt id being polled

/** Polls until the attempt ends, then shows the result and reloads the data. One loop per page. */
async function watchLogin(attempt) {
  const running = watching !== null;
  watching = attempt;
  if (running) return;
  setLoginBusy(true);
  let failures = 0;
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, LOGIN_POLL_MS));
      const want = watching;
      let st;
      try {
        st = await loginStatus();
        failures = 0;
      } catch {
        if (++failures < LOGIN_POLL_MAX_FAILURES) continue;
        showLoginNotice("bad", S.login_failed(S.login_unreachable));
        return;
      }
      if (watching !== want) continue; // a newer attempt started while this answer was on its way
      if (st.attempt !== want && st.state !== "pending") {
        showLoginNotice("bad", S.login_failed(S.login_lost));
        load({ force: true });
        return;
      }
      if (st.state === "pending") {
        if (st.attempt !== want) showLoginPending(st); // started in another tab
        watching = st.attempt;
        continue;
      }
      showLoginResult(st);
      if (st.state === "success") load({ force: true });
      return;
    }
  } finally {
    watching = null;
    setLoginBusy(false);
  }
}

async function startLogin(characterId) {
  if (SAMPLE) {
    showLoginNotice("info", S.login_sample);
    return;
  }
  const btn = $("#login");
  btn.disabled = true;
  for (const b of document.querySelectorAll(".login-again")) b.disabled = true;
  if (!watching) showLoginNotice("info", S.login_starting);
  try {
    // The CSRF token changes with every server start, so fetch it right before use.
    const { csrf_token } = await loginStatus();
    const res = await fetch("/api/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Eve-Wingman-Csrf": csrf_token },
      body: JSON.stringify(characterId === undefined ? {} : { character_id: characterId }),
    });
    const st = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(st.error ?? S.http_error(res.status));
    showLoginPending(st);
    watchLogin(st.attempt);
  } catch (err) {
    showLoginNotice("bad", S.login_failed(err?.message ?? String(err)));
  } finally {
    btn.disabled = false;
    setLoginBusy(watching !== null);
  }
}

/** After a page reload: picks up a login that is still in progress. */
async function resumeLogin() {
  try {
    const st = await loginStatus();
    if (st.state !== "pending") return;
    showLoginPending(st);
    watchLogin(st.attempt);
  } catch {
    // the summary request reports an unreachable server
  }
}

function init() {
  document.title = S.title;
  $("#title").textContent = S.title;
  $("#title").lang = "en"; // a name: Turkish upper-casing would turn its i into İ
  $("#legal").textContent = S.legal;
  $("#refresh").textContent = S.refresh;
  $("#refresh").addEventListener("click", () => load());
  $("#login").textContent = S.login;
  $("#login").addEventListener("click", () => startLogin());
  const lang = $("#lang");
  lang.setAttribute("aria-label", S.lang_label);
  lang.title = S.lang_label;
  lang.append(...Object.entries(LANGS).map(([key, name]) => el("option", { value: key }, name)));
  lang.value = LANG;
  lang.addEventListener("change", () => {
    try {
      localStorage.setItem(LANG_KEY, lang.value);
    } catch {
      return; // nowhere to keep the choice
    }
    location.reload();
  });
  const badge = $("#sample-badge");
  badge.textContent = S.sample_badge;
  badge.hidden = !SAMPLE;
  if (DEMO) {
    $("#login").hidden = true;
    const link = document.createElement("a");
    link.href = S.demo_url;
    link.textContent = S.demo_link;
    const notice = $("#demo-notice");
    notice.append(S.demo_notice, link);
    notice.hidden = false;
  }
  for (const [id, t] of [["pi", S.pi_title], ["skills", S.skills_title], ["industry", S.industry_title], ["mining", S.mining_title], ["wallet", S.wallet_title], ["clones", S.clones_title], ["trading", S.trading_title], ["income", S.income_title], ["orders", S.orders_title], ["notifications", S.notif_title], ["losses", S.losses_title], ["radar", S.radar_title], ["intel", S.intel_title]]) {
    document.querySelector(`#${id} h2`).textContent = t;
  }
  $("#strip").setAttribute("aria-label", S.strip_label);
  initTabs();
  if (SAMPLE) {
    marketInput.value = "Tritanium x1000000\nWarrior II x10\nSecurity Connections";
    fitMarketInput();
    void loadMarket();
  }
  renderLastUpdated();
  load();
  if (!SAMPLE) resumeLogin();
  setInterval(() => load(), REFETCH_MS);
  setInterval(runTickers, TICK_MS);
  setInterval(ensureRadar, TICK_MS);
  // Catch up right away when a background tab becomes visible again (timers get throttled).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (lastLoadedAt && Date.now() - lastLoadedAt >= REFETCH_MS) load();
    else runTickers();
    ensureRadar();
  });
}

init();
