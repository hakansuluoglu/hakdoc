// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { notImplemented } from '../not-implemented';

export class Vault extends Events implements O.Vault {
  adapter!: O.DataAdapter;
  configDir!: string;
  getName(): string {
    throw notImplemented('Vault.getName');
  }
  getFileByPath(path: string): O.TFile | null {
    throw notImplemented('Vault.getFileByPath');
  }
  getFolderByPath(path: string): O.TFolder | null {
    throw notImplemented('Vault.getFolderByPath');
  }
  getAbstractFileByPath(path: string): O.TAbstractFile | null {
    throw notImplemented('Vault.getAbstractFileByPath');
  }
  getRoot(): O.TFolder {
    throw notImplemented('Vault.getRoot');
  }
  create(path: string, data: string, options?: O.DataWriteOptions): Promise<O.TFile> {
    throw notImplemented('Vault.create');
  }
  createBinary(path: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<O.TFile> {
    throw notImplemented('Vault.createBinary');
  }
  createFolder(path: string): Promise<O.TFolder> {
    throw notImplemented('Vault.createFolder');
  }
  read(file: O.TFile): Promise<string> {
    throw notImplemented('Vault.read');
  }
  cachedRead(file: O.TFile): Promise<string> {
    throw notImplemented('Vault.cachedRead');
  }
  readBinary(file: O.TFile): Promise<ArrayBuffer> {
    throw notImplemented('Vault.readBinary');
  }
  getResourcePath(file: O.TFile): string {
    throw notImplemented('Vault.getResourcePath');
  }
  delete(file: O.TAbstractFile, force?: boolean): Promise<void> {
    throw notImplemented('Vault.delete');
  }
  trash(file: O.TAbstractFile, system: boolean): Promise<void> {
    throw notImplemented('Vault.trash');
  }
  rename(file: O.TAbstractFile, newPath: string): Promise<void> {
    throw notImplemented('Vault.rename');
  }
  modify(file: O.TFile, data: string, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('Vault.modify');
  }
  modifyBinary(file: O.TFile, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('Vault.modifyBinary');
  }
  append(file: O.TFile, data: string, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('Vault.append');
  }
  appendBinary(file: O.TFile, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('Vault.appendBinary');
  }
  process(file: O.TFile, fn: (data: string) => string, options?: O.DataWriteOptions): Promise<string> {
    throw notImplemented('Vault.process');
  }
  copy<T extends O.TAbstractFile>(file: T, newPath: string): Promise<T> {
    throw notImplemented('Vault.copy');
  }
  getAllLoadedFiles(): O.TAbstractFile[] {
    throw notImplemented('Vault.getAllLoadedFiles');
  }
  getAllFolders(includeRoot?: boolean): O.TFolder[] {
    throw notImplemented('Vault.getAllFolders');
  }
  static recurseChildren(root: O.TFolder, cb: (file: O.TAbstractFile) => any): void {
    throw notImplemented('Vault.recurseChildren');
  }
  getMarkdownFiles(): O.TFile[] {
    throw notImplemented('Vault.getMarkdownFiles');
  }
  getFiles(): O.TFile[] {
    throw notImplemented('Vault.getFiles');
  }
  on(name: 'create', callback: (file: O.TAbstractFile) => any, ctx?: any): O.EventRef;
  on(name: 'modify', callback: (file: O.TAbstractFile) => any, ctx?: any): O.EventRef;
  on(name: 'delete', callback: (file: O.TAbstractFile) => any, ctx?: any): O.EventRef;
  on(name: 'rename', callback: (file: O.TAbstractFile, oldPath: string) => any, ctx?: any): O.EventRef;
  on(...args: any[]): any {
    throw notImplemented('Vault.on');
  }
}
