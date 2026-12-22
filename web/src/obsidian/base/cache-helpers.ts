// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export function getAllTags(cache: O.CachedMetadata): string[] | null {
  throw notImplemented('getAllTags');
}

export function iterateCacheRefs(cache: O.CachedMetadata, cb: (ref: O.ReferenceCache) => boolean | void): boolean {
  throw notImplemented('iterateCacheRefs');
}

export function iterateRefs(refs: O.Reference[], cb: (ref: O.Reference) => boolean | void): boolean {
  throw notImplemented('iterateRefs');
}

export function resolveSubpath(cache: O.CachedMetadata, subpath: string): O.HeadingSubpathResult | O.BlockSubpathResult | O.FootnoteSubpathResult | null {
  throw notImplemented('resolveSubpath');
}
