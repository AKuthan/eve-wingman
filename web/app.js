// EVE Wingman dashboard (plain ES module, no dependencies, no external requests).
//
// The page is read-only except for the login buttons: POST /api/login asks the local server to open
// EVE's sign-in page in the default browser; the page then polls GET /api/login/status. It never
// sees the sign-in URL or any EVE token. Login is off in sample mode.
//
// Data source: GET /api/summary (same origin). With `?sample` in the URL the page loads
// ./sample-summary.json instead. Sample mode time shift: every timestamp in the sample is
// relative to a fixed generated_at (2026-11-23T18:00:00Z). On load the app shifts all
// timestamp fields (UTC and their `_local` twins, keeping each twin's UTC offset) by
// (now - generated_at), rounded to whole minutes, so generated_at ≈ now and the
// countdowns look like they would on a fresh real response.
//
// All data is inserted with textContent / text nodes only (never innerHTML).

// ---- UI strings (English). Add other languages by adding a sibling object. ------------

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

    login: "Log in character",
    login_again: "Log in again",
    login_reopen: "Reopen sign-in page",
    login_panel_title: "Missing permissions",
    login_panel_count: (n) => (n === 1 ? "1 character" : `${n} characters`),
    login_panel_note: "First add these scopes to your application on the EVE developer page, then log in again and pick the same character: ",
    login_dev_link: "developers.eveonline.com",
    login_dev_url: "https://developers.eveonline.com/applications",
    login_starting: "Starting the login…",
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
      no_client_id: "no client ID is configured. Run \"eve-wingman setup --client-id <id>\" once.",
      failed: "unexpected error. Run \"eve-wingman login\" in a terminal to see the details.",
    },
    login_lost: "the dashboard was restarted while the login was in progress.",
    login_unreachable: "the dashboard server does not answer.",
    login_sample: "Sample data: logging in is turned off here.",

    pi_title: "PI extractors",
    pi_count: (n) => (n === 1 ? "1 running" : `${n} running`),
    pi_col_character: "Character",
    pi_col_where: "System / Planet",
    pi_col_product: "Product",
    pi_col_ends: "Ends",
    pi_col_remaining: "Remaining",
    pi_none: "No running extractors.",
    pi_unknown_product: "Unknown product",
    pi_idle_title: "Idle colonies",
    pi_idle_last_update: (t) => `last viewed ${t}`,
    pi_errors_title: "Characters that could not be loaded",

    storage_title: "PI storage",
    storage_count: (n) => `${n} nearly full`,
    storage_col_structure: "Structure",
    storage_col_fill: "Fill",
    storage_col_viewed: "As of",
    storage_none: "All storage is empty.",
    storage_unknown: "?",
    storage_note: "Contents as of the last time the colony was viewed in the game.",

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
};
const S = STRINGS.en;

// ---- config --------------------------------------------------------------------------

const params = new URLSearchParams(location.search);
const SAMPLE = params.has("sample");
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

const TIME_KEY = /(^generated_at|_time|_date|^last_update)(_local)?$/;

/** Re-renders an offset ISO string shifted by `delta` ms, keeping its UTC offset. */
function shiftIso(iso, delta) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const shifted = t + delta;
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

function renderPi(pi) {
  setSection("pi", S.pi_title, () => {
    const err = sectionError(pi);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    if (!isObj(pi)) return { nodes: [errorBox(S.section_error("missing"))] };

    const extractors = (Array.isArray(pi.extractors) ? pi.extractors : [])
      .slice()
      .sort((a, b) => (parseMs(a?.expiry_time) ?? Infinity) - (parseMs(b?.expiry_time) ?? Infinity));
    const nodes = [];

    if (extractors.length === 0) {
      nodes.push(el("div", { class: "empty" }, S.pi_none));
    } else {
      const rows = el("div", { class: "rows", role: "table" });
      rows.append(
        el("div", { class: "pi-row pi-head", role: "row" },
          el("span", { class: "char", role: "columnheader" }, S.pi_col_character),
          el("span", { class: "where", role: "columnheader" }, S.pi_col_where),
          el("span", { class: "product", role: "columnheader" }, S.pi_col_product),
          el("span", { class: "ends", role: "columnheader" }, S.pi_col_ends),
          el("span", { class: "remaining", role: "columnheader" }, S.pi_col_remaining),
        ),
      );
      for (const x of extractors) {
        const remaining = el("span", { class: "remaining num", role: "cell" });
        const row = el("div", { class: "pi-row", role: "row" },
          el("span", { class: "char", role: "cell" }, charName(x)),
          el("span", { class: "where", role: "cell" },
            x.system ?? "", el("span", { class: "planet-sys" }, " / "), x.planet ?? ""),
          el("span", { class: "product", role: "cell" }, x.product ?? S.pi_unknown_product),
          el("span", { class: "ends", role: "cell", title: x.expiry_time_local ?? "" }, formatLocal(x.expiry_time_local)),
          remaining,
        );
        const end = parseMs(x.expiry_time);
        addTicker((now) => {
          if (end === null) {
            remaining.textContent = "";
            return;
          }
          const left = end - now;
          remaining.textContent = left <= 0 ? S.expired : formatDuration(left);
          row.className = `pi-row ${urgencyClass(left)}`.trim();
        });
        rows.append(row);
      }
      nodes.push(rows);
    }

    const idle = Array.isArray(pi.idle_colonies) ? pi.idle_colonies : [];
    if (idle.length) {
      nodes.push(el("h3", { class: "subhead" }, S.pi_idle_title));
      nodes.push(
        el("ul", { class: "idle-list" },
          idle.map((c) =>
            el("li", null,
              el("strong", null, charName(c)),
              el("span", null, `${c.system ?? ""} / ${c.planet ?? ""}`),
              el("span", { class: "reason" }, c.reason ?? ""),
              c.last_update_local ? el("span", { class: "when" }, S.pi_idle_last_update(formatLocal(c.last_update_local))) : null,
            ),
          ),
        ),
      );
    }

    const errors = Array.isArray(pi.errors) ? pi.errors : [];
    if (errors.length) {
      nodes.push(el("h3", { class: "subhead" }, S.pi_errors_title));
      for (const e of errors) nodes.push(errorBox(`${charName(e)}: ${e?.error ?? ""}`));
    }

    return { nodes, count: S.pi_count(extractors.length) };
  });
}

function renderStorage(st) {
  setSection("storage", S.storage_title, () => {
    const err = sectionError(st);
    if (err) return { nodes: [errorBox(S.section_error(err))] };
    if (!isObj(st) || !Array.isArray(st.structures)) return { nodes: [errorBox(S.section_error("missing"))] };

    const structures = st.structures.filter(isObj);
    const errors = Array.isArray(st.errors) ? st.errors : [];
    const nodes = [];
    if (!structures.length) {
      if (!errors.length) nodes.push(el("div", { class: "empty" }, S.storage_none));
    } else {
      const rows = el("div", { class: "rows", role: "table" },
        el("div", { class: "pi-row pi-head", role: "row" },
          el("span", { class: "char", role: "columnheader" }, S.pi_col_character),
          el("span", { class: "where", role: "columnheader" }, S.pi_col_where),
          el("span", { class: "product", role: "columnheader" }, S.storage_col_structure),
          el("span", { class: "ends", role: "columnheader" }, S.storage_col_viewed),
          el("span", { class: "remaining", role: "columnheader" }, S.storage_col_fill),
        ),
      );
      for (const x of structures) {
        const pct = typeof x.fill_percent === "number" ? x.fill_percent : null;
        const lvl = pct === null ? "" : pct >= FILL_RED ? "lvl-red" : pct >= FILL_YELLOW ? "lvl-yellow" : "";
        const inner = el("span", { class: "fill-bar-in" });
        inner.style.width = `${Math.min(100, Math.max(0, pct ?? 0))}%`; // CSSOM: allowed by the CSP, unlike a style attribute
        const contents = (Array.isArray(x.contents) ? x.contents : [])
          .map((i) => `${i?.item ?? "?"}: ${Number(i?.amount ?? 0).toLocaleString("en-US")}`)
          .join("\n");
        rows.append(
          el("div", { class: `pi-row ${lvl}`.trim(), role: "row", title: contents },
            el("span", { class: "char", role: "cell" }, charName(x)),
            el("span", { class: "where", role: "cell" },
              x.system ?? "", el("span", { class: "planet-sys" }, " / "), x.planet ?? ""),
            el("span", { class: "product", role: "cell" }, x.structure ?? "?"),
            el("span", { class: "ends", role: "cell" }, formatLocal(x.last_update_local)),
            el("span", { class: "remaining num", role: "cell" },
              pct === null ? S.storage_unknown : `${pct.toFixed(1)}%`,
              el("span", { class: "fill-bar", "aria-hidden": "true" }, inner)),
          ),
        );
      }
      nodes.push(rows, el("div", { class: "when" }, S.storage_note));
    }

    if (errors.length) {
      nodes.push(el("h3", { class: "subhead" }, S.pi_errors_title));
      for (const e of errors) nodes.push(errorBox(`${charName(e)}: ${e?.error ?? ""}`));
    }
    const full = structures.filter((x) => x.fill_percent >= FILL_RED).length;
    return { nodes, count: full ? S.storage_count(full) : null };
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
          // Mirrors industryJobs(): an "active" job past end_date is ready.
          const ready = j.ready === true || j.status === "ready" || (j.status === "active" && end !== null && end <= now);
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
  const sections = [
    () => renderLogins(data.logins),
    () => renderPi(data.pi),
    () => renderStorage(data.pi_storage),
    () => renderSkills(data.skill_queue),
    () => renderIndustry(data.industry),
    () => renderWallet(data.wallet),
    () => renderClones(data.clones),
    () => renderTrading(data.wallet_activity),
  ];
  for (const s of sections) s(); // each section catches its own errors
  $("#footer").textContent = S.footer(data.timezone ?? "?");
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
  $("#refresh").textContent = S.refresh;
  $("#refresh").addEventListener("click", () => load());
  $("#login").textContent = S.login;
  $("#login").addEventListener("click", () => startLogin());
  const badge = $("#sample-badge");
  badge.textContent = S.sample_badge;
  badge.hidden = !SAMPLE;
  for (const [id, t] of [["pi", S.pi_title], ["storage", S.storage_title], ["skills", S.skills_title], ["industry", S.industry_title], ["wallet", S.wallet_title], ["clones", S.clones_title], ["trading", S.trading_title]]) {
    document.querySelector(`#${id} h2`).textContent = t;
  }
  renderLastUpdated();
  load();
  if (!SAMPLE) resumeLogin();
  setInterval(() => load(), REFETCH_MS);
  setInterval(runTickers, TICK_MS);
  // Catch up right away when a background tab becomes visible again (timers get throttled).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (lastLoadedAt && Date.now() - lastLoadedAt >= REFETCH_MS) load();
    else runTickers();
  });
}

init();
