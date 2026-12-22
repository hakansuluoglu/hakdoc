// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export abstract class TAbstractFile implements O.TAbstractFile {
  vault!: O.Vault;
  path!: string;
  name!: string;
  parent!: O.TFolder | null;
}

export class TFile extends TAbstractFile implements O.TFile {
  stat!: O.FileStats;
  basename!: string;
  extension!: string;
}

export class TFolder extends TAbstractFile implements O.TFolder {
  children!: O.TAbstractFile[];
  isRoot(): boolean {
    throw notImplemented('TFolder.isRoot');
  }
}

export class TExternalFile extends TFile implements O.TExternalFile {
  getRealPath(): string {
    throw notImplemented('TExternalFile.getRealPath');
  }
}
