// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { notImplemented } from '../not-implemented';

export class SecretStorage extends Events implements O.SecretStorage {
  setSecret(id: string, secret: string): void {
    throw notImplemented('SecretStorage.setSecret');
  }
  getSecret(id: string): string | null {
    throw notImplemented('SecretStorage.getSecret');
  }
  listSecrets(): string[] {
    throw notImplemented('SecretStorage.listSecrets');
  }
}
