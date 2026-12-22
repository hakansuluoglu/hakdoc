/** Helpers over `CachedMetadata` that the public API exports. */
import type {
  BlockSubpathResult,
  CachedMetadata,
  FootnoteSubpathResult,
  HeadingCache,
  HeadingSubpathResult,
  Reference,
  ReferenceCache,
} from 'obsidian';
import { parseFrontMatterTags } from './frontmatter.ts';
import { stripHeading } from './links.ts';

/** Frontmatter tags (each with `#`) followed by the inline tags; duplicates are kept. */
export function getAllTags(cache: CachedMetadata): string[] | null {
  if (cache === null || cache === undefined) return null;
  const tags = parseFrontMatterTags(cache.frontmatter ?? null) ?? [];
  if (cache.tags !== undefined) {
    for (const entry of cache.tags) tags.push(entry.tag);
  }
  return tags;
}

/** Calls `cb` for each reference until it returns `true`; returns whether it did. */
export function iterateRefs(refs: Reference[], cb: (ref: Reference) => boolean | void): boolean {
  for (const ref of refs) {
    if (cb(ref) === true) return true;
  }
  return false;
}

/** Iterates the links, then the embeds of a note. */
export function iterateCacheRefs(cache: CachedMetadata, cb: (ref: ReferenceCache) => boolean | void): boolean {
  const visit = cb as (ref: Reference) => boolean | void;
  if (cache.links !== undefined && iterateRefs(cache.links, visit)) return true;
  if (cache.embeds !== undefined && iterateRefs(cache.embeds, visit)) return true;
  return false;
}

function headingKey(text: string): string {
  return stripHeading(text).toLowerCase();
}

const FOOTNOTE_PART = /^\[\^(.+)]$/;

/**
 * Resolves a subpath (`#Heading`, `#A#B`, `#^block`, `#[^footnote]`) inside
 * one note. Matching ignores case; headings are compared after stripping the
 * punctuation that cannot appear in a link.
 */
export function resolveSubpath(
  cache: CachedMetadata,
  subpath: string,
): HeadingSubpathResult | BlockSubpathResult | FootnoteSubpathResult | null {
  const parts = subpath.split('#').filter((part) => part !== '');
  if (parts.length === 0) return null;

  if (parts.length === 1) {
    const part = parts[0]!;
    if (part.startsWith('^')) {
      const key = part.slice(1).toLowerCase();
      const block = cache.blocks?.[key];
      if (block === undefined) return null;
      const list = cache.listItems?.find((item) => item.id !== undefined && item.id.toLowerCase() === key) ?? null;
      // `list` is null, not absent, when the block is not a list item: callers test it for truthiness.
      return { type: 'block', block, list, start: block.position.start, end: block.position.end } as BlockSubpathResult;
    }
    const footnoteId = FOOTNOTE_PART.exec(part)?.[1]?.toLowerCase();
    if (footnoteId !== undefined) {
      const footnote = cache.footnotes?.find((entry) => entry.id.toLowerCase() === footnoteId);
      if (footnote !== undefined) {
        return { type: 'footnote', footnote, start: footnote.position.start, end: footnote.position.end };
      }
    }
  }

  const headings = cache.headings ?? [];
  let index = 0;
  let level = 0;
  let current: HeadingCache | null = null;
  for (const part of parts) {
    const wanted = headingKey(part);
    current = null;
    for (; index < headings.length; index++) {
      const heading = headings[index]!;
      if (heading.level > level && headingKey(heading.heading) === wanted) {
        current = heading;
        level = heading.level;
        index++;
        break;
      }
    }
    if (current === null) return null;
  }
  if (current === null) return null;

  let next: HeadingCache | null = null;
  for (; index < headings.length; index++) {
    if (headings[index]!.level <= level) {
      next = headings[index]!;
      break;
    }
  }
  // `next` is null for the last section, which then runs to the end of the file.
  return {
    type: 'heading',
    current,
    next,
    start: current.position.start,
    end: next === null ? null : next.position.start,
  } as HeadingSubpathResult;
}
