/**
 * EVE SSO access token verification (src/auth.ts verifyTokenWithKeys) against a key set made
 * here: no network, no real tokens.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { type CryptoKey, SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { cachedTokenUsable, verifyTokenWithKeys } from "../auth.js";

const CLIENT_ID = "test-client-id";
const KID = "JWT-Signature-Key";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const other = await generateKeyPair("RS256");
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: KID, alg: "RS256", use: "sig" }] });

interface Claims {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  exp?: number | string;
  name?: string;
  scp?: string | string[];
}

function sign(claims: Claims = {}, key: CryptoKey = privateKey): Promise<string> {
  const c = { iss: "https://login.eveonline.com", aud: [CLIENT_ID, "EVE Online"], sub: "CHARACTER:EVE:90000001", exp: "20m", name: "Test Pilot", ...claims };
  const body: Record<string, unknown> = { name: c.name };
  if ("scp" in claims) body.scp = claims.scp;
  return new SignJWT(body)
    .setProtectedHeader({ alg: "RS256", kid: KID, typ: "JWT" })
    .setIssuer(c.iss)
    .setAudience(c.aud)
    .setSubject(c.sub)
    .setExpirationTime(c.exp)
    .sign(key);
}

test("a valid token gives the character, its scopes and the expiry", async () => {
  const before = Date.now();
  const info = await verifyTokenWithKeys(await sign({ scp: ["esi-skills.read_skills.v1", "esi-wallet.read_character_wallet.v1"] }), keys, CLIENT_ID);
  assert.equal(info.characterId, 90000001);
  assert.equal(info.name, "Test Pilot");
  assert.deepEqual(info.scopes, ["esi-skills.read_skills.v1", "esi-wallet.read_character_wallet.v1"]);
  assert.ok(info.exp > before + 19 * 60_000 && info.exp < before + 21 * 60_000, String(info.exp));
});

test("scp may be one string or missing, and the bare issuer host is accepted", async () => {
  assert.deepEqual((await verifyTokenWithKeys(await sign({ scp: "esi-planets.manage_planets.v1" }), keys, CLIENT_ID)).scopes, ["esi-planets.manage_planets.v1"]);
  assert.deepEqual((await verifyTokenWithKeys(await sign({ iss: "login.eveonline.com" }), keys, CLIENT_ID)).scopes, []);
});

test("tokens that must be refused", async (t) => {
  const refused = (name: string, token: () => Promise<string>, clientId = CLIENT_ID) =>
    t.test(name, async () => {
      await assert.rejects(async () => verifyTokenWithKeys(await token(), keys, clientId));
    });
  await refused("signed with another key", () => sign({}, other.privateKey));
  await refused("another issuer", () => sign({ iss: "https://login.example.com" }));
  await refused("without the EVE Online audience", () => sign({ aud: [CLIENT_ID] }));
  await refused("for another client ID", () => sign({ aud: ["someone-else", "EVE Online"] }));
  await refused("our client ID differs", () => sign(), "another-client-id");
  await refused("subject is not a character", () => sign({ sub: "CORPORATION:EVE:98000001" }));
  await refused("expired", () => sign({ exp: Math.floor(Date.now() / 1000) - 3600 }));
  await refused("payload changed after signing", async () => {
    const [h, p, s] = (await sign()).split(".");
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    payload.sub = "CHARACTER:EVE:90000002";
    return [h, Buffer.from(JSON.stringify(payload)).toString("base64url"), s].join(".");
  });
  await refused("unsigned (alg none)", async () => {
    const [, p] = (await sign()).split(".");
    return [Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"), p, ""].join(".");
  });
});

test("a cached token is dropped when it is about to expire or the character logged in again", () => {
  const now = Date.parse("2026-12-29T11:00:00Z");
  const login = "2026-12-29T10:00:00.000Z";
  const cached = { token: "t", exp: now + 10 * 60_000, login };
  assert.equal(cachedTokenUsable(cached, { addedAt: login }, now), true);
  assert.equal(cachedTokenUsable(undefined, { addedAt: login }, now), false);
  assert.equal(cachedTokenUsable({ ...cached, exp: now + 30_000 }, { addedAt: login }, now), false, "less than a minute left");
  // `eve-wingman login` ran in another process: the record is newer than the cached token.
  assert.equal(cachedTokenUsable(cached, { addedAt: "2026-12-29T10:54:08.310Z" }, now), false);
  // Logged out elsewhere: nothing to compare with, the caller no longer lists the character.
  assert.equal(cachedTokenUsable(cached, undefined, now), true);
});
