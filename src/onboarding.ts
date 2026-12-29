/**
 * First-run guidance: what is still missing before the tools can answer, and the two ways to fix it
 * without reading the manual:
 *  - `setup` MCP tool: the AI client walks the user through it (status, save the client ID, open the
 *    EVE sign-in page, open the dashboard);
 *  - runWizard(): the same steps as questions in a terminal (`npx eve-wingman`).
 * Nothing here reads game data, and no token, authorization URL or `state` is ever returned or printed.
 */
import readline from "node:readline/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { LoginError, type LoginErrorCode, login, openBrowser } from "./auth.js";
import {
  type AppConfig,
  type CharacterRecord,
  type ClientIdOptions,
  type ClientIdSource,
  DEFAULT_CALLBACK_PORT,
  PROFILES,
  PROFILE_SCOPES,
  type Profile,
  clientIdSource,
  loadConfig,
  missingScopes,
  resolveCallbackPort,
  resolveProfile,
  saveConfig,
} from "./config.js";
import { DEFAULT_DASHBOARD_PORT, type Dashboard, startDashboard } from "./dashboard.js";
import type { Context } from "./tools.js";

export const DEV_APPS_URL = "https://developers.eveonline.com/applications";
export const README_URL = "https://github.com/AKuthan/eve-wingman#readme";

/** An EVE SSO client ID is 32 hexadecimal characters. Returns it trimmed and lower-cased, or throws. */
export function parseClientId(text: string): string {
  const id = text.trim().replace(/^["'`]|["'`]$/g, "");
  if (!/^[0-9a-f]{32}$/i.test(id)) {
    throw new Error("That does not look like a Client ID: it is 32 letters and digits (0-9, a-f), shown on your application's page under \"Client ID\". Do not paste the Secret Key.");
  }
  return id.toLowerCase();
}

/** What to type into the "Create New Application" form at DEV_APPS_URL. */
export function registrationSteps(profile: Profile, port: number = DEFAULT_CALLBACK_PORT): string[] {
  return [
    `Open ${DEV_APPS_URL}, sign in with your EVE account and press "Create New Application".`,
    'Name: anything, e.g. "EVE Wingman". Description: anything.',
    'Connection type: "Authentication & API Access".',
    profile === "pi"
      ? `Permissions (scopes): add ${PROFILE_SCOPES.pi[0]}. EVE calls it "manage planets"; EVE Wingman only reads.`
      : `Permissions (scopes): add these ${PROFILE_SCOPES.full.length}, all read-only in use: ${PROFILE_SCOPES.full.join(", ")}.`,
    `Callback URL: http://localhost:${port}/callback`,
    'Press "Create Application", then copy the "Client ID" (not the Secret Key; it is never needed).',
  ];
}

export interface SetupStatus {
  /** True when at least one character can be read. */
  ready: boolean;
  /** env: EVE_CLIENT_ID; config: saved with setup; builtin: the shared application; missing: none yet. */
  client_id: ClientIdSource | "missing";
  profile: Profile;
  callback_url: string;
  characters: { character: string; missing_scopes: string[] }[];
  /** The one thing to do next, in plain words. */
  next_step: string;
  /** Only while the client ID is missing: how to create the EVE application. */
  create_application?: string[];
}

/** Pure: what is configured and what to do next. */
export function setupStatus(cfg: AppConfig, opts: ClientIdOptions = {}): SetupStatus {
  const source = clientIdSource(cfg, opts);
  const profile = resolveProfile(cfg, opts);
  const port = resolveCallbackPort(cfg);
  const characters = cfg.characters.map((c) => ({ character: c.name, missing_scopes: missingScopes(c, profile) as string[] }));
  const lacking = characters.filter((c) => c.missing_scopes.length);
  const base = { client_id: source ?? ("missing" as const), profile, callback_url: `http://localhost:${port}/callback`, characters };
  if (!source) {
    return {
      ...base,
      ready: false,
      next_step:
        "Create a free EVE application (about two minutes, done once; steps in create_application), then pass its Client ID to this tool as client_id. " +
        `Planets (PI) only? Then the application needs just ${PROFILE_SCOPES.pi[0]}; pass profile "pi" together with client_id.`,
      create_application: registrationSteps(cfg.profile ?? "full", port),
    };
  }
  if (!characters.length) {
    return { ...base, ready: false, next_step: 'Log in a character: call this tool with action "login". A browser opens on EVE\'s own sign-in page; pick the character there.' };
  }
  if (lacking.length) {
    return {
      ...base,
      ready: true,
      next_step:
        `Works, but ${lacking.map((c) => c.character).join(", ")} lack(s) some permissions, so some tools will report a missing scope. ` +
        'Call this tool with action "login" and pick that character again' +
        (source === "builtin" ? "." : "; first add the missing scopes to your application at " + DEV_APPS_URL + "."),
    };
  }
  return { ...base, ready: true, next_step: 'Ready. Ask about your characters, or call this tool with action "dashboard" to open the local dashboard. Another character: action "login".' };
}

/**
 * Saves a client ID and / or profile, like `eve-wingman setup --client-id … --profile …`. The ID is not
 * validated here: the guided paths check it with parseClientId() first, the CLI flag takes it as given.
 */
export async function saveSetup(change: { clientId?: string; profile?: Profile; port?: number }): Promise<AppConfig> {
  const cfg = await loadConfig();
  // Resolved before the client ID is stored: saving one must not turn a new installation into "full".
  cfg.profile = change.profile ?? resolveProfile(cfg);
  if (change.clientId) cfg.clientId = change.clientId.trim();
  if (change.port !== undefined) cfg.callbackPort = change.port;
  await saveConfig(cfg);
  return cfg;
}

// ---- MCP tool ---------------------------------------------------------------------

/** Public login state: names and fixed codes only. */
export type ToolLogin =
  | { state: "idle" }
  | { state: "pending"; note: string }
  | { state: "success"; character: string; missing_scopes: string[] }
  | { state: "error"; error: LoginErrorCode | "failed"; hint: string };

const LOGIN_HINTS: Record<LoginErrorCode | "failed", string> = {
  no_client_id: "No EVE application is configured yet; see next_step.",
  port_in_use: "The callback port is busy: another login is waiting (in the dashboard or a terminal). Finish or close that one, then try again.",
  timeout: 'No answer from EVE within 5 minutes. If EVE showed "invalid scope", the application lacks a scope the profile asks for: add it on the EVE developer page, or switch to profile "pi".',
  sso_refused: "EVE did not grant the login.",
  would_narrow: 'That character is already logged in with more access than the "pi" profile asks for; nothing was changed. Set profile "full", or log the character out first.',
  failed: "Unexpected error. Run `npx eve-wingman login` in a terminal to see the details.",
};

export interface OnboardingDeps {
  login?: (open: (url: string) => void) => Promise<CharacterRecord>;
  open?: (url: string) => void;
  startDashboard?: typeof startDashboard;
}

/**
 * Registers the `setup` tool. It changes only this computer's config file and never touches the game:
 * the EVE login it starts is the same read-only one `eve-wingman login` runs.
 */
export function registerOnboardingTool(server: McpServer, ctx: Context, deps: OnboardingDeps = {}): void {
  const runLogin = deps.login ?? ((open) => login(() => {}, open));
  const open = deps.open ?? openBrowser;
  const start = deps.startDashboard ?? startDashboard;
  let loginState: ToolLogin = { state: "idle" };
  let dash: Dashboard | undefined;

  const beginLogin = () => {
    if (loginState.state === "pending") return;
    loginState = { state: "pending", note: "EVE's sign-in page was opened in the default browser. Call this tool again (no arguments) after signing in to see the result." };
    void (async () => runLogin(open))().then(
      async (c) => {
        const profile = resolveProfile(await loadConfig().catch((): AppConfig => ({ characters: [] })));
        loginState = { state: "success", character: c.name, missing_scopes: missingScopes(c, profile) };
      },
      (err) => {
        // Raw messages can quote SSO responses; only the code leaves this function.
        const error = err instanceof LoginError ? err.code : "failed";
        loginState = { state: "error", error, hint: LOGIN_HINTS[error] };
      },
    );
  };

  const openDashboard = async (): Promise<string> => {
    const fallback = `http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}/`;
    try {
      dash ??= await start({ ctx, port: DEFAULT_DASHBOARD_PORT, login: (o) => login(() => {}, o), profile: async () => resolveProfile(await loadConfig()) });
    } catch (err: any) {
      // Already running (`eve-wingman dashboard` in a terminal, or another AI client): just show that one.
      if (err?.code !== "EADDRINUSE") throw err;
    }
    const url = dash?.url ?? fallback;
    open(url);
    return url;
  };

  server.registerTool(
    "setup",
    {
      title: "Set up EVE Wingman",
      description:
        'First-run setup and status of EVE Wingman on this computer. Call it without arguments when the user wants to set up, install, connect or log in, or when another tool says nothing is set up or no character is logged in: it returns what is configured and next_step, the one thing to do next. Walk the user through next_step in plain words, one step at a time. client_id saves the Client ID of the user\'s own EVE application; action "login" opens EVE\'s sign-in page in the browser to add a character (once per character; returns at once, call again for the result); action "dashboard" opens the local dashboard page. It only writes EVE Wingman\'s own config file; it never changes anything in the game and never needs a secret key or password: do not ask for one.',
      inputSchema: {
        client_id: z.string().min(1).max(100).optional().describe("Client ID of the user's own EVE application (32 hex characters), to save it"),
        profile: z.enum(PROFILES).optional().describe('What logins ask for: "full" = every tool, "pi" = planets only'),
        action: z.enum(["status", "login", "dashboard"]).optional().describe('"login" opens the EVE sign-in page, "dashboard" opens the local dashboard; default "status"'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ client_id, profile, action }) => {
      try {
        if (client_id !== undefined || profile !== undefined) {
          const before = await loadConfig();
          // create_application lists every scope, so a first client ID saved here means "full" unless told otherwise.
          const fresh = before.profile === undefined && !before.clientId && !before.characters.length;
          await saveSetup({ clientId: client_id === undefined ? undefined : parseClientId(client_id), profile: profile ?? (fresh && client_id !== undefined ? "full" : undefined) });
        }
        const extra: Record<string, unknown> = {};
        if (action === "login") {
          if (!clientIdSource(await loadConfig())) loginState = { state: "error", error: "no_client_id", hint: LOGIN_HINTS.no_client_id };
          else beginLogin();
        }
        if (action === "dashboard") {
          extra.dashboard = { url: await openDashboard(), note: "Opened in the default browser. It runs while this AI client is open; `npx eve-wingman dashboard` in a terminal runs it on its own." };
        }
        const status = setupStatus(await loadConfig());
        const body = { ...status, ...(loginState.state !== "idle" && { login: loginState }), ...extra };
        // A finished result is reported once; the next status call starts clean.
        if (loginState.state === "success" || loginState.state === "error") loginState = { state: "idle" };
        return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text" as const, text: (err as Error).message ?? String(err) }] };
      }
    },
  );
}

// ---- terminal wizard ----------------------------------------------------------------

export interface WizardIo {
  ask: (question: string) => Promise<string>;
  print: (line: string) => void;
  open: (url: string) => void;
  login: () => Promise<CharacterRecord>;
  /** Starts the dashboard and resolves once it is listening. */
  dashboard: () => Promise<void>;
  clientIdOptions?: ClientIdOptions;
}

const yes = (answer: string, fallback: boolean) => (answer.trim() ? /^(y|e)/i.test(answer.trim()) : fallback);

/**
 * Guided setup in a terminal: EVE application (skipped when there is a client ID), characters, dashboard.
 * Returns true when the dashboard was started (the process then keeps running).
 */
export async function runWizard(io: WizardIo): Promise<boolean> {
  const { ask, print } = io;
  print("EVE Wingman setup. Everything stays on this computer; EVE Wingman only reads.\n");

  let cfg = await loadConfig();
  if (!clientIdSource(cfg, io.clientIdOptions)) {
    print("Step 1 of 3: your EVE application (free, about two minutes, done once)\n");
    const which = await ask("What should EVE Wingman be able to read?\n  1) Everything: skills, wallet, market, industry, mail, planets (recommended)\n  2) Planets (PI) only\nChoose 1 or 2 [1]: ");
    const profile: Profile = which.trim() === "2" ? "pi" : "full";
    const port = resolveCallbackPort(cfg);
    print("");
    registrationSteps(profile, port).forEach((s, i) => print(`  ${i + 1}. ${s}`));
    print("");
    await ask("Press Enter to open that page in your browser...");
    io.open(DEV_APPS_URL);
    for (;;) {
      const answer = await ask("\nPaste the Client ID here and press Enter: ");
      try {
        cfg = await saveSetup({ clientId: parseClientId(answer), profile });
        break;
      } catch (err) {
        print((err as Error).message);
      }
    }
    print("Saved.\n");
  } else {
    print("Step 1 of 3: EVE application: done.\n");
  }

  print("Step 2 of 3: your characters");
  if (cfg.characters.length) print(`Logged in: ${cfg.characters.map((c) => c.name).join(", ")}`);
  let more = cfg.characters.length ? yes(await ask("Log in another character? [y/N]: "), false) : true;
  while (more) {
    print("\nA browser opens on EVE's own sign-in page. Sign in and pick one character.");
    if (resolveProfile(cfg, io.clientIdOptions) === "pi") print('EVE calls the permission "manage planets"; EVE Wingman only reads your colonies.');
    try {
      const c = await io.login();
      print(`Logged in ${c.name}. Its token is kept in this computer's credential store.`);
    } catch (err) {
      print(`Login failed: ${(err as Error).message ?? err}`);
      if (err instanceof LoginError && err.code === "timeout") print('If EVE showed "invalid scope", add the scopes from step 1 to your application and try again.');
    }
    cfg = await loadConfig();
    more = yes(
      await ask(cfg.characters.length ? "Log in another character? For another account, sign out of EVE in the browser first. [y/N]: " : "Try again? [Y/n]: "),
      !cfg.characters.length,
    );
  }

  print("\nStep 3 of 3: use it");
  print("  In your AI client (Claude, Cursor, VS Code): add the server with command `npx` and arguments `-y eve-wingman`.");
  print(`  Copy-paste blocks for each client: ${README_URL}`);
  print('  Then ask, for example: "Which of my extractors end today?"\n');
  if (!cfg.characters.length) {
    print("No character is logged in yet. Run `npx eve-wingman` again when you are ready.");
    return false;
  }
  if (!yes(await ask("Open the dashboard now? [Y/n]: "), true)) return false;
  await io.dashboard();
  return true;
}

/** WizardIo.ask / print on the real terminal. */
export function terminalIo(): { ask: WizardIo["ask"]; print: WizardIo["print"]; close: () => void } {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  // Without a listener readline swallows Ctrl+C and the pending question never resolves.
  rl.on("SIGINT", () => process.exit(130));
  return { ask: (q) => rl.question(q), print: (line) => console.log(line), close: () => rl.close() };
}
