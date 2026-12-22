// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class FileSystemAdapter implements O.FileSystemAdapter {
  getName(): string {
    throw notImplemented('FileSystemAdapter.getName');
  }
  getBasePath(): string {
    throw notImplemented('FileSystemAdapter.getBasePath');
  }
  mkdir(normalizedPath: string): Promise<void> {
    throw notImplemented('FileSystemAdapter.mkdir');
  }
  trashSystem(normalizedPath: string): Promise<boolean> {
    throw notImplemented('FileSystemAdapter.trashSystem');
  }
  trashLocal(normalizedPath: string): Promise<void> {
    throw notImplemented('FileSystemAdapter.trashLocal');
  }
  rmdir(normalizedPath: string, recursive: boolean): Promise<void> {
    throw notImplemented('FileSystemAdapter.rmdir');
  }
  read(normalizedPath: string): Promise<string> {
    throw notImplemented('FileSystemAdapter.read');
  }
  readBinary(normalizedPath: string): Promise<ArrayBuffer> {
    throw notImplemented('FileSystemAdapter.readBinary');
  }
  write(normalizedPath: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('FileSystemAdapter.write');
  }
  writeBinary(normalizedPath: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('FileSystemAdapter.writeBinary');
  }
  append(normalizedPath: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('FileSystemAdapter.append');
  }
  appendBinary(normalizedPath: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('FileSystemAdapter.appendBinary');
  }
  process(normalizedPath: string, fn: (data: string) => string, options?: O.DataWriteOptions): Promise<string> {
    throw notImplemented('FileSystemAdapter.process');
  }
  getResourcePath(normalizedPath: string): string {
    throw notImplemented('FileSystemAdapter.getResourcePath');
  }
  getFilePath(normalizedPath: string): string {
    throw notImplemented('FileSystemAdapter.getFilePath');
  }
  remove(normalizedPath: string): Promise<void> {
    throw notImplemented('FileSystemAdapter.remove');
  }
  rename(normalizedPath: string, normalizedNewPath: string): Promise<void> {
    throw notImplemented('FileSystemAdapter.rename');
  }
  copy(normalizedPath: string, normalizedNewPath: string): Promise<void> {
    throw notImplemented('FileSystemAdapter.copy');
  }
  exists(normalizedPath: string, sensitive?: boolean): Promise<boolean> {
    throw notImplemented('FileSystemAdapter.exists');
  }
  stat(normalizedPath: string): Promise<O.Stat | null> {
    throw notImplemented('FileSystemAdapter.stat');
  }
  list(normalizedPath: string): Promise<O.ListedFiles> {
    throw notImplemented('FileSystemAdapter.list');
  }
  getFullPath(normalizedPath: string): string {
    throw notImplemented('FileSystemAdapter.getFullPath');
  }
  static readLocalFile(path: string): Promise<ArrayBuffer> {
    throw notImplemented('FileSystemAdapter.readLocalFile');
  }
  static mkdir(path: string): Promise<void> {
    throw notImplemented('FileSystemAdapter.mkdir');
  }
}

export class CapacitorAdapter implements O.CapacitorAdapter {
  getName(): string {
    throw notImplemented('CapacitorAdapter.getName');
  }
  mkdir(normalizedPath: string): Promise<void> {
    throw notImplemented('CapacitorAdapter.mkdir');
  }
  trashSystem(normalizedPath: string): Promise<boolean> {
    throw notImplemented('CapacitorAdapter.trashSystem');
  }
  trashLocal(normalizedPath: string): Promise<void> {
    throw notImplemented('CapacitorAdapter.trashLocal');
  }
  rmdir(normalizedPath: string, recursive: boolean): Promise<void> {
    throw notImplemented('CapacitorAdapter.rmdir');
  }
  read(normalizedPath: string): Promise<string> {
    throw notImplemented('CapacitorAdapter.read');
  }
  readBinary(normalizedPath: string): Promise<ArrayBuffer> {
    throw notImplemented('CapacitorAdapter.readBinary');
  }
  write(normalizedPath: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('CapacitorAdapter.write');
  }
  writeBinary(normalizedPath: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('CapacitorAdapter.writeBinary');
  }
  append(normalizedPath: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('CapacitorAdapter.append');
  }
  appendBinary(normalizedPath: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('CapacitorAdapter.appendBinary');
  }
  process(normalizedPath: string, fn: (data: string) => string, options?: O.DataWriteOptions): Promise<string> {
    throw notImplemented('CapacitorAdapter.process');
  }
  getResourcePath(normalizedPath: string): string {
    throw notImplemented('CapacitorAdapter.getResourcePath');
  }
  remove(normalizedPath: string): Promise<void> {
    throw notImplemented('CapacitorAdapter.remove');
  }
  rename(normalizedPath: string, normalizedNewPath: string): Promise<void> {
    throw notImplemented('CapacitorAdapter.rename');
  }
  copy(normalizedPath: string, normalizedNewPath: string): Promise<void> {
    throw notImplemented('CapacitorAdapter.copy');
  }
  exists(normalizedPath: string, sensitive?: boolean): Promise<boolean> {
    throw notImplemented('CapacitorAdapter.exists');
  }
  stat(normalizedPath: string): Promise<O.Stat | null> {
    throw notImplemented('CapacitorAdapter.stat');
  }
  list(normalizedPath: string): Promise<O.ListedFiles> {
    throw notImplemented('CapacitorAdapter.list');
  }
  getFullPath(normalizedPath: string): string {
    throw notImplemented('CapacitorAdapter.getFullPath');
  }
}
