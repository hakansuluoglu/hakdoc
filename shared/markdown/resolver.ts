/**
 * Link resolution and link generation over a plain set of vault paths
 * (design/compat/vault-format.md section 3). Nothing here touches files: the
 * metadata cache on the client and the agent on the server feed it paths.
 */
import type { CachedMetadata, Reference } from 'obsidian';
import { encodeLinkUrl, getLinkpath } from './links.ts';

export type LinkFormat = 'shortest' | 'relative' | 'absolute';

export interface LinkOptions {
  /** `app.json` `newLinkFormat`. Default `shortest`. */
  newLinkFormat?: LinkFormat;
  /** `app.json` `useMarkdownLinks`. Default `false` (wikilinks). */
  useMarkdownLinks?: boolean;
}

function lastSegment(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

/** Folder part of a vault path; `''` for a file at the root. */
export function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

function isMarkdownPath(path: string): boolean {
  return path.length > 3 && path.slice(-3).toLowerCase() === '.md';
}

/** Shortest first; among equal lengths, lexicographic by full path. */
function byLengthThenPath(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** Resolves leading `./` and `../` against a folder. */
function joinRelative(folder: string, link: string): string {
  const segments = folder === '' ? [] : folder.split('/');
  let rest = link;
  for (;;) {
    if (rest.startsWith('./')) {
      rest = rest.slice(2);
    } else if (rest.startsWith('../')) {
      rest = rest.slice(3);
      segments.pop();
    } else {
      break;
    }
  }
  segments.push(rest);
  return segments.join('/');
}

/**
 * The file index link resolution runs on: every file of the vault tree, of
 * any extension, findable by its lower-cased name.
 *
 * Where the reference implementation's result depends on the order in which
 * files happened to enter its index, this one is deterministic: ties are
 * broken lexicographically by full path.
 */
export class LinkResolver {
  private readonly paths = new Set<string>();
  private readonly byName = new Map<string, string[]>();

  constructor(paths?: Iterable<string>) {
    if (paths !== undefined) {
      for (const path of paths) this.add(path);
    }
  }

  get size(): number {
    return this.paths.size;
  }

  has(path: string): boolean {
    return this.paths.has(path);
  }

  /** All indexed paths, in insertion order. */
  all(): IterableIterator<string> {
    return this.paths.values();
  }

  add(path: string): void {
    if (this.paths.has(path)) return;
    this.paths.add(path);
    const name = lastSegment(path).toLowerCase();
    const bucket = this.byName.get(name);
    if (bucket === undefined) this.byName.set(name, [path]);
    else bucket.push(path);
  }

  remove(path: string): void {
    if (!this.paths.delete(path)) return;
    const name = lastSegment(path).toLowerCase();
    const bucket = this.byName.get(name);
    if (bucket === undefined) return;
    const index = bucket.indexOf(path);
    if (index !== -1) bucket.splice(index, 1);
    if (bucket.length === 0) this.byName.delete(name);
  }

  rename(oldPath: string, newPath: string): void {
    this.remove(oldPath);
    this.add(newPath);
  }

  clear(): void {
    this.paths.clear();
    this.byName.clear();
  }

  /** An independent copy, for comparing resolution before and after a change. */
  clone(): LinkResolver {
    return new LinkResolver(this.paths);
  }

  /**
   * The ranked destinations of a link path (`getLinkpathDest`). `linkpath`
   * must not contain a subpath; `sourcePath` need not exist, only its folder
   * matters.
   */
  candidates(linkpath: string, sourcePath: string): string[] {
    if (linkpath === '') return sourcePath !== '' && this.paths.has(sourcePath) ? [sourcePath] : [];

    // Candidates come from the file name alone; `.md` is the only extension that may be left out.
    let link = linkpath.toLowerCase();
    let name = lastSegment(link);
    let found = name.includes('.') ? this.byName.get(name) : undefined;
    if (found === undefined) {
      link += '.md';
      name = lastSegment(link);
      found = this.byName.get(name);
      if (found === undefined) return [];
    }
    if (found.length === 1 && !link.includes('/')) return [found[0]!];

    const folder = folderOf(sourcePath).toLowerCase();
    if (link.startsWith('./') || link.startsWith('../')) {
      link = joinRelative(folder, link);
      const exact = exactMatch(found, link);
      if (exact !== null) return [exact];
    }
    if (link.startsWith('/')) link = link.slice(1);
    const exact = exactMatch(found, link);
    if (exact !== null) return [exact];
    if (linkpath.startsWith('/')) return [];

    // Plain string suffix and prefix tests, as observed: no folder-boundary check.
    const near: string[] = [];
    const far: string[] = [];
    for (const path of found) {
      const lower = path.toLowerCase();
      if (!lower.endsWith(link)) continue;
      (lower.startsWith(folder) ? near : far).push(path);
    }
    near.sort(byLengthThenPath);
    far.sort(byLengthThenPath);
    return near.concat(far);
  }

  /** `getFirstLinkpathDest`: the best destination, or `null` when the link is unresolved. */
  resolve(linkpath: string, sourcePath: string): string | null {
    return this.candidates(linkpath, sourcePath)[0] ?? null;
  }
}

/** The candidate whose full path equals `link` ignoring case; the lexicographically first if several do. */
function exactMatch(candidates: string[], link: string): string | null {
  let best: string | null = null;
  for (const path of candidates) {
    if (path.toLowerCase() === link && (best === null || path < best)) best = path;
  }
  return best;
}

function relativePath(fromFolder: string, to: string): string {
  const from = fromFolder === '' ? [] : fromFolder.split('/');
  const target = to.split('/');
  let common = 0;
  while (common < from.length && common < target.length - 1 && from[common] === target[common]) common++;
  return '../'.repeat(from.length - common) + target.slice(common).join('/');
}

/**
 * Link text for a file as seen from `sourcePath` (`metadataCache.fileToLinktext`).
 *
 * `shortest` yields the bare name only when that name resolves to exactly
 * this one file; a name shared with another file always gets the full path.
 */
export function fileToLinktext(
  resolver: LinkResolver,
  path: string,
  sourcePath: string,
  omitMdExtension = true,
  format: LinkFormat = 'shortest',
): string {
  const strip = omitMdExtension && isMarkdownPath(path);
  const full = strip ? path.slice(0, -3) : path;
  if (format === 'absolute') return full;
  if (format === 'relative') return relativePath(folderOf(sourcePath), full);
  const short = lastSegment(full);
  const candidates = resolver.candidates(short, sourcePath);
  return candidates.length === 1 && candidates[0] === path ? short : full;
}

/**
 * A link to `path` written the way the user's settings ask for
 * (`fileManager.generateMarkdownLink`). Never adds the embed `!`.
 */
export function generateMarkdownLink(
  resolver: LinkResolver,
  path: string,
  sourcePath: string,
  subpath = '',
  alias = '',
  options: LinkOptions = {},
): string {
  const useMarkdownLinks = options.useMarkdownLinks ?? false;
  let text = fileToLinktext(resolver, path, sourcePath, !useMarkdownLinks, options.newLinkFormat ?? 'shortest') + subpath;
  // A link inside the same note is just the subpath.
  if (path === sourcePath && subpath !== '') text = subpath;

  if (!useMarkdownLinks) {
    if (alias !== '' && alias.toLowerCase() === text.toLowerCase()) {
      // The alias only changes the spelling: write it as the target instead.
      text = alias;
      alias = '';
    }
    return alias === '' ? `[[${text}]]` : `[[${text}|${alias}]]`;
  }

  let display = alias;
  if (display === '' && isMarkdownPath(path)) display = lastSegment(path).slice(0, -3);
  return `[${display}](${encodeLinkUrl(text)})`;
}

/** A note's outgoing links, counted per destination. */
export interface NoteLinks {
  /** Destination path to number of references (`resolvedLinks[sourcePath]`). */
  resolved: Record<string, number>;
  /** Link path as written, without subpath and `.md`, to number of references (`unresolvedLinks[sourcePath]`). */
  unresolved: Record<string, number>;
}

/**
 * Resolves every link, embed and frontmatter link of a note. Subpaths do not
 * matter for counting: `[[A#x]]` and `[[A]]` both count towards `A.md`.
 */
export function resolveNoteLinks(resolver: LinkResolver, cache: CachedMetadata, sourcePath: string): NoteLinks {
  const resolved: Record<string, number> = {};
  const unresolved: Record<string, number> = {};
  const count = (ref: Reference): void => {
    const linkpath = getLinkpath(ref.link);
    const destination = resolver.resolve(linkpath, sourcePath);
    if (destination !== null) {
      resolved[destination] = (Object.hasOwn(resolved, destination) ? resolved[destination]! : 0) + 1;
    } else {
      const key = isMarkdownPath(linkpath) ? linkpath.slice(0, -3) : linkpath;
      unresolved[key] = (Object.hasOwn(unresolved, key) ? unresolved[key]! : 0) + 1;
    }
  };
  cache.links?.forEach(count);
  cache.embeds?.forEach(count);
  cache.frontmatterLinks?.forEach(count);
  return { resolved, unresolved };
}
