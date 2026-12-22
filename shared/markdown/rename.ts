/**
 * Rewriting a note's links after files were renamed or moved
 * (design/compat/vault-format.md section 2.8).
 *
 * A reference is touched only when what it resolves to has changed: it now
 * resolves to nothing, or its ranked list of candidate files differs from the
 * one before the rename (a renamed file counts as the same file under its new
 * path). The new text is generated with the current link format,
 * so a link written in another style is converted when, and only when, it has
 * to change anyway.
 */
import type { CachedMetadata, Reference } from 'obsidian';
import { encodeLinkUrl, parseLinktext } from './links.ts';
import { fileToLinktext } from './resolver.ts';
import type { LinkFormat, LinkResolver } from './resolver.ts';

export interface RenameContext {
  /** Path of the note whose text is rewritten, as it is now. */
  sourcePath: string;
  /** Its path before the rename, when the note itself was moved. Defaults to `sourcePath`. */
  oldSourcePath?: string;
  /** The file index as it was before the rename. */
  before: LinkResolver;
  /** The file index as it is now. */
  after: LinkResolver;
  /** Old path to new path for every file that was renamed. */
  renamed: ReadonlyMap<string, string>;
  /** `app.json` `newLinkFormat`. Default `shortest`. */
  newLinkFormat?: LinkFormat;
}

/** Replace `text.slice(start, end)` with `text`. */
export interface LinkEdit {
  start: number;
  end: number;
  text: string;
}

function lastSegment(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

function withoutMd(path: string): string {
  return path.length > 3 && path.slice(-3).toLowerCase() === '.md' ? path.slice(0, -3) : path;
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

interface Retarget {
  /** New link text including the subpath. */
  link: string;
  /** The file the reference resolved to, before and after the rename. */
  oldTarget: string;
  newTarget: string;
}

/** The new link text for a reference, or `null` when it must stay as it is. */
function retarget(link: string, isWikilink: boolean, context: RenameContext): Retarget | null {
  const { path, subpath } = parseLinktext(link);
  // A link into the same note never needs its target rewritten.
  if (path === '') return null;
  const before = context.before.candidates(path, context.oldSourcePath ?? context.sourcePath);
  if (before.length === 0) return null;
  const after = context.after.candidates(path, context.sourcePath);
  // Candidates are compared as files, not as path strings: a file that was
  // only moved or renamed is still the same candidate, so a link that keeps
  // resolving to the same files in the same order is left exactly as written.
  if (after.length > 0 && sameList(before.map((candidate) => context.renamed.get(candidate) ?? candidate), after)) return null;
  const oldTarget = before[0]!;
  const newTarget = context.renamed.get(oldTarget) ?? oldTarget;
  const next =
    fileToLinktext(context.after, newTarget, context.sourcePath, isWikilink, context.newLinkFormat ?? 'shortest') + subpath;
  return next === link ? null : { link: next, oldTarget, newTarget };
}

function rewriteWikilink(original: string, oldLink: string, target: Retarget): string | null {
  const open = original.startsWith('!') ? 3 : 2;
  if (original.slice(open - 2, open) !== '[[' || !original.endsWith(']]')) return null;
  const inner = original.slice(open, -2);
  const pipe = inner.indexOf('|', 1);
  if (pipe === -1) return original.slice(0, open) + target.link + ']]';
  // Keep the pipe exactly as written: inside a table it is escaped.
  const separator = inner.charAt(pipe - 1) === '\\' ? '\\|' : '|';
  let alias = inner.slice(pipe + 1);
  const oldPath = parseLinktext(oldLink).path;
  if (oldPath.includes('/') && alias.trim() === withoutMd(lastSegment(oldPath))) {
    // An alias that merely repeated the file name follows the rename.
    alias = withoutMd(lastSegment(target.newTarget));
  }
  return original.slice(0, open) + target.link + separator + alias + ']]';
}

const BLANK = /\s/;

function rewriteMarkdownLink(original: string, target: Retarget): string | null {
  const labelStart = original.startsWith('!') ? 2 : 1;
  if (original.charAt(labelStart - 1) !== '[') return null;
  let depth = 1;
  let labelEnd = -1;
  for (let index = labelStart; index < original.length; index++) {
    const char = original.charAt(index);
    if (char === '\\') index++;
    else if (char === '[') depth++;
    else if (char === ']' && --depth === 0) {
      labelEnd = index;
      break;
    }
  }
  if (labelEnd === -1 || original.charAt(labelEnd + 1) !== '(') return null;

  let destStart = labelEnd + 2;
  while (destStart < original.length && BLANK.test(original.charAt(destStart))) destStart++;
  const angle = original.charAt(destStart) === '<';
  let destEnd: number;
  if (angle) {
    destEnd = original.indexOf('>', destStart) + 1;
    if (destEnd === 0) return null;
  } else {
    let parens = 0;
    destEnd = destStart;
    for (; destEnd < original.length - 1; destEnd++) {
      const char = original.charAt(destEnd);
      if (char === '\\') destEnd++;
      else if (BLANK.test(char)) break;
      else if (char === '(') parens++;
      else if (char === ')' && parens-- === 0) break;
    }
  }

  let label = original.slice(labelStart, labelEnd);
  if (target.oldTarget !== target.newTarget) {
    // The text follows only when it was exactly the old name or the old path.
    if (label === withoutMd(lastSegment(target.oldTarget))) label = withoutMd(lastSegment(target.newTarget));
    else if (label === withoutMd(target.oldTarget)) label = withoutMd(target.newTarget);
  }
  const destination = angle ? `<${target.link}>` : encodeLinkUrl(target.link);
  return original.slice(0, labelStart) + label + original.slice(labelEnd, destStart) + destination + original.slice(destEnd);
}

function rewriteReference(ref: Reference, context: RenameContext): string | null {
  const isWikilink = ref.original.startsWith('[[') || ref.original.startsWith('![[');
  const target = retarget(ref.link, isWikilink, context);
  if (target === null) return null;
  const next = isWikilink ? rewriteWikilink(ref.original, ref.link, target) : rewriteMarkdownLink(ref.original, target);
  return next === null || next === ref.original ? null : next;
}

/**
 * The edits that make a note's links follow a rename. `cache` must be the
 * metadata of exactly `text`. Edits are ordered by position and do not overlap.
 */
export function planLinkRewrites(text: string, cache: CachedMetadata, context: RenameContext): LinkEdit[] {
  const edits: LinkEdit[] = [];

  for (const ref of [...(cache.links ?? []), ...(cache.embeds ?? [])]) {
    const { start, end } = ref.position;
    // A cache that does not belong to this text must not corrupt it.
    if (text.slice(start.offset, end.offset) !== ref.original) continue;
    const next = rewriteReference(ref, context);
    if (next !== null) edits.push({ start: start.offset, end: end.offset, text: next });
  }

  // Frontmatter links carry no position: they are found by their text inside the YAML block.
  const frontmatter = cache.frontmatterPosition;
  if (frontmatter !== undefined && cache.frontmatterLinks !== undefined) {
    const seen = new Set<string>();
    for (const ref of cache.frontmatterLinks) {
      if (seen.has(ref.original)) continue;
      seen.add(ref.original);
      const next = rewriteReference(ref, context);
      if (next === null) continue;
      let from = frontmatter.start.offset;
      for (;;) {
        const at = text.indexOf(ref.original, from);
        if (at === -1 || at + ref.original.length > frontmatter.end.offset) break;
        from = at + ref.original.length;
        // Only a whole property value is a link, and a value starting with `[` has to be quoted in YAML:
        // the same text inside a longer string is left alone.
        const quote = text.charAt(at - 1);
        if ((quote === '"' || quote === "'") && text.charAt(from) === quote) {
          edits.push({ start: at, end: from, text: next });
        }
      }
    }
  }

  edits.sort((a, b) => a.start - b.start);
  return edits.filter((edit, index) => index === 0 || edit.start >= edits[index - 1]!.end);
}

/** Applies edits produced for exactly this text. */
export function applyLinkEdits(text: string, edits: LinkEdit[]): string {
  let out = '';
  let at = 0;
  for (const edit of edits) {
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

/**
 * Returns the note's text with every link that the rename affected rewritten.
 * The text comes back unchanged (the same string) when nothing has to change.
 */
export function rewriteLinksForRename(text: string, cache: CachedMetadata, context: RenameContext): string {
  const edits = planLinkRewrites(text, cache, context);
  return edits.length === 0 ? text : applyLinkEdits(text, edits);
}
