import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A stable id per vault folder, minted once and kept in the data directory. The client uses it to key
 * per-device state in localStorage (which plugins are enabled on this device, for example), so it must
 * not change when the server restarts and must differ between vaults served from the same origin.
 */
export function vaultAppId(dataDir: string, vaultDir: string): string {
  const file = path.join(dataDir, 'vault-ids.json');
  let ids: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') ids = parsed as Record<string, string>;
  } catch {
    // Missing or unreadable: start a new map.
  }
  const existing = ids[vaultDir];
  if (typeof existing === 'string' && /^[0-9a-f]{16}$/.test(existing)) return existing;
  const id = crypto.randomBytes(8).toString('hex');
  ids[vaultDir] = id;
  fs.writeFileSync(file, JSON.stringify(ids, null, 2), { mode: 0o600 });
  return id;
}
