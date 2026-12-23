// The classes of this folder against the seam types the composition module will plug them into
// (design/seams.md §2.5). The assignments are checked by `tsc`; the test body only keeps them alive.
import { describe, expect, it } from 'vitest';
import type * as I from '../internal';
import { CapacitorAdapter, FileSystemAdapter } from './adapters';
import { FileManager } from './file-manager';
import { HttpAdapter } from './http-adapter';
import { Vault } from './vault';

const adapterConstructor: I.HttpAdapterConstructor = HttpAdapter;
const vaultConstructor: I.VaultConstructor = Vault;
const fileManagerConstructor: I.FileManagerConstructor = FileManager;
const constructors: Pick<I.AppConstructors, 'HttpAdapter' | 'Vault' | 'FileManager'> = {
  HttpAdapter,
  Vault,
  FileManager,
};

describe('vault/ seam conformance', () => {
  it('offers the three constructors App takes from this folder', () => {
    expect(adapterConstructor).toBe(HttpAdapter);
    expect(vaultConstructor).toBe(Vault);
    expect(fileManagerConstructor).toBe(FileManager);
    expect(Object.keys(constructors)).toEqual(['HttpAdapter', 'Vault', 'FileManager']);
  });

  it('keeps the native adapters as exports that are never the vault adapter', () => {
    expect(typeof FileSystemAdapter).toBe('function');
    expect(typeof CapacitorAdapter).toBe('function');
    expect(HttpAdapter.prototype instanceof FileSystemAdapter).toBe(false);
  });

  it('has the undocumented vault members with the observed arities', () => {
    const arities: Record<string, number> = {
      readConfigJson: 1,
      writeConfigJson: 3,
      deleteConfigJson: 1,
      getConfigFile: 1,
      readPluginData: 1,
      writePluginData: 3,
      readJson: 1,
      writeJson: 3,
      exists: 2,
      readRaw: 1,
      getAvailablePath: 2,
      getAvailablePathForAttachments: 3,
      checkPath: 1,
      setConfigDir: 1,
      getConfig: 1,
      setConfig: 2,
      getAbstractFileByPathInsensitive: 1,
    };
    for (const [name, arity] of Object.entries(arities)) {
      const member = (Vault.prototype as unknown as Record<string, unknown>)[name];
      expect(typeof member, name).toBe('function');
      expect((member as (...args: unknown[]) => unknown).length, name).toBe(arity);
    }
  });
});
