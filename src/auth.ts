import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { spawn } from "node:child_process";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import {
  type AppConfig,
  type CharacterRecord,
  PROFILE_SCOPES,
  droppedScopes,
  loadConfig,
  missingScopes,
  resolveCallbackPort,
  resolveClientId,
  resolveProfile,
  saveConfig,
  userAgent,
} from "./config.js";
import { deleteRefreshToken, loadRefreshToken, saveRefreshToken } from "./tokenStore.js";

/**
 * EVE SSO, Authorization Code + PKCE (no client secret), per
 * https://developers.eveonline.com/docs/services/sso/
 * Endpoints are discovered from the well-known metadata document.
 */

const WELL_KNOWN = "https://login.eveonline.com/.well-known/oauth-authorization-server";
const VALID_ISSUERS = ["login.eveonline.com", "https://login.eveonline.com"];

interface SsoMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  revocation_endpoint?: string;
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
  refresh_token: string;
}

interface EveJwt extends JWTPayload {
  name?: string;
  scp?: string | string[];
}

let metadataPromise: Promise<SsoMetadata> | undefined;
let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

/** Escapes text for use inside HTML. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
}

function metadata(): Promise<SsoMetadata> {
  metadataPromise ??= fetch(WELL_KNOWN, { headers: { "User-Agent": userAgent() } }).then(async (r) => {
    if (!r.ok) throw new Error(`SSO discovery failed: HTTP ${r.status}`);
    return (await r.json()) as SsoMetadata;
  });
  metadataPromise.catch(() => (metadataPromise = undefined));
  return metadataPromise;
}

const b64url = (buf: Buffer) => buf.toString("base64url");

async function tokenRequest(form: Record<string, string>): Promise<TokenResponse> {
  const { token_endpoint } = await metadata();
  const res = await fetch(token_endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Host: new URL(token_endpoint).host,
      "User-Agent": userAgent(),
    },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    // Only the standard OAuth error fields go into the message, never the raw response body.
    let code: string | undefined;
    let description: string | undefined;
    try {
      const parsed = JSON.parse(text) as { error?: unknown; error_description?: unknown };
      if (typeof parsed.error === "string") code = parsed.error;
      if (typeof parsed.error_description === "string") description = parsed.error_description;
    } catch {
      /* not JSON: report the status alone */
    }
    const detail = [code, description].filter(Boolean).join(": ");
    const err = new Error(`SSO token request failed: HTTP ${res.status}${detail ? ` ${detail}` : ""}`) as Error & { ssoErrorCode?: string };
    err.ssoErrorCode = code;
    throw err;
  }
  return JSON.parse(text) as TokenResponse;
}

export interface VerifiedToken {
  characterId: number;
  name: string;
  scopes: string[];
  exp: number;
}

/**
 * Checks an EVE SSO access token against the given keys: RS256 signature, expiry, issuer,
 * the "EVE Online" audience plus this client ID, and a character subject.
 * Exported for tests; production code goes through verifyAccessToken.
 */
export async function verifyTokenWithKeys(token: string, keys: JWTVerifyGetKey, clientId: string): Promise<VerifiedToken> {
  const { payload } = await jwtVerify<EveJwt>(token, keys, { issuer: VALID_ISSUERS, audience: "EVE Online", algorithms: ["RS256"] });
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(clientId)) throw new Error("Access token audience does not contain this client ID");
  const m = /^CHARACTER:EVE:(\d+)$/.exec(payload.sub ?? "");
  if (!m) throw new Error(`Unexpected token subject: ${payload.sub}`);
  const scopes = payload.scp === undefined ? [] : Array.isArray(payload.scp) ? payload.scp : [payload.scp];
  return { characterId: Number(m[1]), name: payload.name ?? m[1], scopes, exp: (payload.exp ?? 0) * 1000 };
}

async function verifyAccessToken(token: string, clientId: string): Promise<VerifiedToken> {
  const { jwks_uri } = await metadata();
  jwks ??= createRemoteJWKSet(new URL(jwks_uri), { headers: { "User-Agent": userAgent() } });
  return verifyTokenWithKeys(token, jwks, clientId);
}

export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

export type LoginErrorCode = "no_client_id" | "port_in_use" | "timeout" | "sso_refused" | "would_narrow";

/** A login failure with a stable code, so callers can show their own text instead of the raw message. */
export class LoginError extends Error {
  constructor(
    public readonly code: LoginErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LoginError";
  }
}

/**
 * Interactive login for one character. Used by `eve-wingman login` and the dashboard.
 * `log` receives the authorization URL (it contains `state`); `open` shows it to the user.
 */
export async function login(
  log: (msg: string) => void = console.log,
  open: (url: string) => void = openBrowser,
): Promise<CharacterRecord> {
  const cfg = await loadConfig();
  let clientId: string;
  try {
    clientId = resolveClientId(cfg);
  } catch (err) {
    throw new LoginError("no_client_id", (err as Error).message);
  }
  const profile = resolveProfile(cfg);
  const port = resolveCallbackPort(cfg);
  const redirectUri = `http://localhost:${port}/callback`;
  const { authorization_endpoint } = await metadata();

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));

  const authUrl = new URL(authorization_endpoint);
  authUrl.search = new URLSearchParams({
    response_type: "code",
    redirect_uri: redirectUri,
    client_id: clientId,
    scope: PROFILE_SCOPES[profile].join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  }).toString();

  const code = await new Promise<string>((resolve, reject) => {
    const servers: http.Server[] = [];
    const close = () => servers.forEach((s) => s.close());
    const timer = setTimeout(() => {
      close();
      reject(new LoginError("timeout", "Timed out waiting for the SSO callback (5 minutes)."));
    }, 5 * 60_000);

    const handler: http.RequestListener = (req, res) => {
      const u = new URL(req.url ?? "/", redirectUri);
      if (u.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const finish = (ok: boolean, msg: string) => {
        res.writeHead(ok ? 200 : 400, {
          "Content-Type": "text/html; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
        // msg can carry the "error" query parameter, so it is escaped before it goes into the page.
        res.end(`<!doctype html><meta charset="utf-8"><title>eve-wingman</title><body style="font-family:sans-serif;padding:2em"><h2>${escapeHtml(msg)}</h2><p>You can close this tab.</p>`);
      };
      if (u.searchParams.get("state") !== state) {
        finish(false, "State mismatch — login rejected.");
        return; // keep waiting; could be a stale tab
      }
      const c = u.searchParams.get("code");
      if (!c) {
        finish(false, `Login failed: ${u.searchParams.get("error") ?? "no code"}`);
        clearTimeout(timer);
        close();
        reject(new LoginError("sso_refused", `SSO returned no code: ${u.searchParams.get("error_description") ?? u.searchParams.get("error")}`));
        return;
      }
      finish(true, "Login successful.");
      clearTimeout(timer);
      close();
      resolve(c);
    };

    // Browsers may resolve "localhost" to IPv4 or IPv6; listen on both loopbacks only.
    let listening = 0;
    let failures = 0;
    for (const host of ["127.0.0.1", "::1"]) {
      const s = http.createServer(handler);
      servers.push(s);
      s.on("error", (err) => {
        failures++;
        if (failures === 2) {
          clearTimeout(timer);
          reject(new LoginError("port_in_use", `Could not listen on port ${port}: ${(err as Error).message}`));
        }
      });
      s.listen(port, host, () => {
        if (++listening === 1) {
          log(`Opening browser for EVE SSO login...\nIf it does not open, visit:\n${authUrl.toString()}\n`);
          open(authUrl.toString());
        }
      });
    }
  });

  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    code_verifier: verifier,
  });
  const info = await verifyAccessToken(tokens.access_token, clientId);
  const dropped = droppedScopes((await loadConfig()).characters.find((c) => c.id === info.characterId), info.scopes, profile);
  if (dropped.length) {
    throw new LoginError(
      "would_narrow",
      `${info.name} is already logged in with more access than the ${profile} profile asks for (${dropped.join(", ")}). ` +
        "Nothing was changed. Log the character out first to reduce its access, or run `eve-wingman setup --profile full`.",
    );
  }
  const missing = missingScopes(info, profile);
  if (missing.length) log(`Warning: token is missing scopes: ${missing.join(", ")}`);

  // A refresh of the old token still in flight (dashboard) must not finish after us and put the
  // old-scoped tokens back. From here to accessCache.set() nothing yields, so none can start.
  while (refreshing.has(info.characterId)) await refreshing.get(info.characterId)?.catch(() => {});
  saveRefreshToken(info.characterId, tokens.refresh_token);
  const record: CharacterRecord = {
    id: info.characterId,
    name: info.name,
    scopes: info.scopes,
    addedAt: new Date().toISOString(),
  };
  accessCache.set(info.characterId, { token: tokens.access_token, exp: info.exp, login: record.addedAt });

  const fresh = await loadConfig();
  // Saved with the first character: from then on the config alone no longer looks new.
  fresh.profile ??= profile;
  fresh.characters = fresh.characters.filter((c) => c.id !== record.id).concat(record);
  await saveConfig(fresh);
  return record;
}

export async function logout(character: CharacterRecord): Promise<void> {
  deleteRefreshToken(character.id);
  accessCache.delete(character.id);
  const cfg = await loadConfig();
  cfg.characters = cfg.characters.filter((c) => c.id !== character.id);
  await saveConfig(cfg);
}

// ---- access token management -------------------------------------------------

export interface CachedToken {
  token: string;
  /** Expiry, ms since the epoch. */
  exp: number;
  /** `addedAt` of the character's config record when the token was obtained. */
  login?: string;
}

const accessCache = new Map<number, CachedToken>();
const refreshing = new Map<number, Promise<string>>();

/** Returns a valid access token, refreshing (and rotating the stored refresh token) when needed. */
/**
 * Whether a cached access token can still be used: it has at least a minute left and the
 * character has not logged in again since it was obtained. A login from another process
 * (`eve-wingman login` while the MCP server or the dashboard runs) rewrites the config
 * record and the stored refresh token; the token cached here still has the old scopes, and
 * ESI answers 401 for a scope the config already lists.
 */
export function cachedTokenUsable(cached: CachedToken | undefined, record: Pick<CharacterRecord, "addedAt"> | undefined, now = Date.now()): boolean {
  if (!cached || cached.exp - 60_000 <= now) return false;
  return !record || record.addedAt === cached.login;
}

export async function getAccessToken(characterId: number, cfg?: AppConfig): Promise<string> {
  const cached = accessCache.get(characterId);
  if (cached && cached.exp - 60_000 > Date.now()) {
    // Reading the config is cheap next to the ESI request the token is for.
    const record = (cfg ?? (await loadConfig())).characters.find((c) => c.id === characterId);
    if (cachedTokenUsable(cached, record)) return cached.token;
  }

  let p = refreshing.get(characterId);
  if (!p) {
    p = (async () => {
      const config = cfg ?? (await loadConfig());
      const clientId = resolveClientId(config);
      const refreshToken = loadRefreshToken(characterId);
      if (!refreshToken) {
        throw new Error(`No refresh token in the OS keychain for character ${characterId}. Run \`eve-wingman login\`.`);
      }
      let tokens: TokenResponse;
      try {
        tokens = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId });
      } catch (err: any) {
        if (err?.ssoErrorCode === "invalid_grant") {
          throw new Error(`Refresh token for character ${characterId} was revoked or expired. Run \`eve-wingman login\` again.`);
        }
        throw err;
      }
      const info = await verifyAccessToken(tokens.access_token, clientId);
      if (info.characterId !== characterId) throw new Error("Refreshed token belongs to a different character");
      // EVE SSO may rotate refresh tokens; always persist the latest one.
      if (tokens.refresh_token && tokens.refresh_token !== refreshToken) saveRefreshToken(characterId, tokens.refresh_token);
      accessCache.set(characterId, {
        token: tokens.access_token,
        exp: info.exp,
        login: config.characters.find((c) => c.id === characterId)?.addedAt,
      });
      return tokens.access_token;
    })().finally(() => refreshing.delete(characterId));
    refreshing.set(characterId, p);
  }
  return p;
}
