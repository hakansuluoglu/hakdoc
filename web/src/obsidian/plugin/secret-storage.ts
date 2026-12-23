import type * as O from 'obsidian';
import { Events } from '../base/events';
import type * as I from '../internal';

const VALID_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * `app.secretStorage`. The public getters are synchronous, so the secrets are fetched once at boot
 * (`load()`) and kept in memory; writes update the map at once and go to the server behind it.
 * The values live in the server's data directory, never in the vault.
 */
export class SecretStorage extends Events implements O.SecretStorage, I.SecretStorageBoot {
  app: I.AppInternal;
  /** Id -> value, as last loaded or written by this tab. */
  secrets: Map<string, string>;

  constructor(app: I.AppInternal) {
    super();
    this.app = app;
    this.secrets = new Map();
  }

  async load(): Promise<void> {
    try {
      this.secrets = new Map(Object.entries(await this.app.api.secrets()));
    } catch (error) {
      // Secrets are optional equipment: without them plugins see "not set", the app still starts.
      console.error('Failed to load stored secrets', error);
    }
  }

  setSecret(id: string, secret: string): void {
    if (typeof id !== 'string' || !VALID_ID.test(id)) throw new Error(`Invalid secret ID: ${String(id)}`);
    this.secrets.set(id, String(secret));
    this.app.api.setSecret(id, String(secret)).catch((error: unknown) => console.error(`Failed to store secret ${id}`, error));
    this.trigger('change', id);
  }

  getSecret(id: string): string | null {
    return this.secrets.get(id) ?? null;
  }

  listSecrets(): string[] {
    return Array.from(this.secrets.keys());
  }

  /** Not in the typings: removes a secret (the keychain settings need it). */
  deleteSecret(id: string): void {
    if (!this.secrets.delete(id)) return;
    this.app.api.deleteSecret(id).catch((error: unknown) => console.error(`Failed to delete secret ${id}`, error));
    this.trigger('change', id);
  }
}
