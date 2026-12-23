// The file tree's node classes (vault-format §2.1). Plugins hold on to these objects and compare them
// by identity, so a rename moves the same object to its new path instead of replacing it.
import type * as O from 'obsidian';
import { ROOT_PATH, fileName, splitName } from './paths';

export abstract class TAbstractFile implements O.TAbstractFile {
  vault: O.Vault;
  path: string;
  name: string;
  parent: O.TFolder | null;
  /** Set once the entry has left the tree; code that kept a reference can tell it is stale. */
  deleted: boolean;

  constructor(vault: O.Vault, path: string) {
    this.vault = vault;
    this.path = path;
    this.name = '';
    this.parent = null;
    this.deleted = false;
    this.setPath(path);
  }

  /** Points the entry at a new path and recomputes the fields derived from it. */
  setPath(path: string): void {
    this.path = path;
    this.name = path === ROOT_PATH ? '' : fileName(path);
  }
}

export class TFile extends TAbstractFile implements O.TFile {
  stat: O.FileStats;
  basename: string;
  extension: string;

  constructor(vault: O.Vault, path: string) {
    super(vault, path);
    this.stat = { ctime: 0, mtime: 0, size: 0 };
    // `setPath` ran in the base constructor, before these fields existed on the instance.
    const parts = splitName(this.name);
    this.basename = parts.basename;
    this.extension = parts.extension;
  }

  setPath(path: string): void {
    super.setPath(path);
    const parts = splitName(this.name);
    this.basename = parts.basename;
    this.extension = parts.extension;
  }
}

export class TFolder extends TAbstractFile implements O.TFolder {
  children: O.TAbstractFile[];

  constructor(vault: O.Vault, path: string) {
    super(vault, path);
    this.children = [];
  }

  isRoot(): boolean {
    return this.path === ROOT_PATH;
  }
}

/** A file outside the vault. HakDoc has no such files: the class exists for `instanceof` and is never instantiated. */
export class TExternalFile extends TFile implements O.TExternalFile {
  getRealPath(): string {
    return this.path;
  }
}
