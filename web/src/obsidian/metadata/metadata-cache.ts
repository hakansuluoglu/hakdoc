// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { Events } from '../base/events';
import { notImplemented } from '../not-implemented';

export class MetadataCache extends Events implements O.MetadataCache {
  getFirstLinkpathDest(linkpath: string, sourcePath: string): O.TFile | null {
    throw notImplemented('MetadataCache.getFirstLinkpathDest');
  }
  getFileCache(file: O.TFile): O.CachedMetadata | null {
    throw notImplemented('MetadataCache.getFileCache');
  }
  getCache(path: string): O.CachedMetadata | null {
    throw notImplemented('MetadataCache.getCache');
  }
  fileToLinktext(file: O.TFile, sourcePath: string, omitMdExtension?: boolean): string {
    throw notImplemented('MetadataCache.fileToLinktext');
  }
  resolvedLinks!: Record<string, Record<string, number>>;
  unresolvedLinks!: Record<string, Record<string, number>>;
  on(name: 'changed', callback: (file: O.TFile, data: string, cache: O.CachedMetadata) => any, ctx?: any): O.EventRef;
  on(name: 'deleted', callback: (file: O.TFile, prevCache: O.CachedMetadata | null) => any, ctx?: any): O.EventRef;
  on(name: 'resolve', callback: (file: O.TFile) => any, ctx?: any): O.EventRef;
  on(name: 'resolved', callback: () => any, ctx?: any): O.EventRef;
  on(...args: any[]): any {
    throw notImplemented('MetadataCache.on');
  }
}
