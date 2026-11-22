import { Entry } from "@napi-rs/keyring";

/**
 * Refresh tokens live only in the OS credential store:
 * Windows Credential Manager, macOS Keychain, or Secret Service on Linux.
 */
const SERVICE = "eve-wingman";

const entry = (characterId: number) => new Entry(SERVICE, `character:${characterId}`);

export function saveRefreshToken(characterId: number, token: string): void {
  entry(characterId).setPassword(token);
}

export function loadRefreshToken(characterId: number): string | undefined {
  try {
    return entry(characterId).getPassword() ?? undefined;
  } catch {
    return undefined; // NoEntry on some platforms
  }
}

export function deleteRefreshToken(characterId: number): void {
  try {
    entry(characterId).deletePassword();
  } catch {
    /* already gone */
  }
}
