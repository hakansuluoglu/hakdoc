/**
 * Link text helpers: the public `getLinkpath` / `parseLinktext` /
 * `stripHeading*` functions and the wikilink, embed-size and Markdown-URL
 * rules the parser and the renderer share.
 */

const NBSP = / /g;

/** No-break spaces become spaces, then Unicode NFC. Does not trim. */
function normalizeSpaces(text: string): string {
  return text.replace(NBSP, ' ').normalize('NFC');
}

/** Link text normalisation applied by the parser: NBSP to space, trim, NFC. */
export function normalizeLinktext(text: string): string {
  return normalizeSpaces(text).trim();
}

/** Everything before the first `#`: the part of a link that names a file. */
export function getLinkpath(linktext: string): string {
  return parseLinktext(linktext).path;
}

/**
 * Splits link text at the first `#`. `subpath` keeps its leading `#`. The
 * alias pipe is not handled here; the Markdown parser splits it off earlier.
 */
export function parseLinktext(linktext: string): { path: string; subpath: string } {
  const text = normalizeSpaces(linktext);
  const hash = text.indexOf('#');
  if (hash === -1) return { path: text, subpath: '' };
  return { path: text.slice(0, hash), subpath: text.slice(hash) };
}

const HEADING_STRIP = /[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\\r\n]/g;
const HEADING_LINK_STRIP = /[:#|^\\\r\n]|%%|\[\[|]]/g;
const WHITESPACE_RUN = /\s+/g;

/** Normalises a heading for matching: punctuation that cannot survive in a link becomes a space. */
export function stripHeading(heading: string): string {
  return heading.replace(HEADING_STRIP, ' ').replace(WHITESPACE_RUN, ' ').trim();
}

/** Prepares a heading for use inside a link: only what would break the link is removed. */
export function stripHeadingForLink(heading: string): string {
  return heading.replace(HEADING_LINK_STRIP, ' ').replace(WHITESPACE_RUN, ' ').trim();
}

/** Display text of a link without an alias: `Note#A#B` reads `Note > A > B`. */
export function linkDisplayText(link: string): string {
  if (!link.includes('#')) return link;
  return link
    .split('#')
    .filter((part) => part !== '')
    .join(' > ');
}

export interface ParsedWikilink {
  /** Normalised target including the subpath. */
  link: string;
  /** Text after the first pipe, trimmed; `null` without a pipe. */
  alias: string | null;
  /** Alias, or the default display text. */
  displayText: string;
}

/**
 * Parses the text between `[[` and `]]`.
 *
 * The split is at the first pipe that is not the very first character; a
 * backslash right before it (the escape a table cell needs) is dropped.
 */
export function parseWikilinkInner(inner: string): ParsedWikilink {
  const pipe = inner.indexOf('|', 1);
  if (pipe === -1) {
    const link = normalizeLinktext(inner);
    return { link, alias: null, displayText: linkDisplayText(link) };
  }
  let target = inner.slice(0, pipe);
  if (target.endsWith('\\')) target = target.slice(0, -1);
  const alias = inner.slice(pipe + 1).trim();
  return { link: normalizeLinktext(target), alias, displayText: alias };
}

export interface EmbedDisplay {
  alt: string;
  width?: number;
  height?: number;
}

const EMBED_SIZE = /^\s*(\d+)\s*(?:x\s*(\d+)\s*)?$/;

/**
 * Splits an embed's display text (wikilink alias or image alt) into alt text
 * and size. Only the part after the last pipe can be a size (`W` or `WxH`,
 * decimal digits); when nothing is left of it the fallback is the alt text.
 */
export function parseEmbedDisplay(display: string | null, fallbackAlt: string): EmbedDisplay {
  if (display === null) return { alt: fallbackAlt };
  const pipe = display.lastIndexOf('|');
  const match = EMBED_SIZE.exec(pipe === -1 ? display : display.slice(pipe + 1));
  if (!match) return { alt: display };
  const rest = pipe === -1 ? '' : display.slice(0, pipe);
  const result: EmbedDisplay = { alt: rest === '' ? fallbackAlt : rest, width: Number(match[1]) };
  const height = match[2] === undefined ? 0 : Number(match[2]);
  // A zero height is never emitted.
  if (height !== 0) result.height = height;
  return result;
}

/** A Markdown link is internal when it is relative or has no `:` at all. */
export function isInternalUrl(url: string): boolean {
  return url.startsWith('./') || url.startsWith('../') || !url.includes(':');
}

/**
 * The link text a Markdown-link URL stands for: percent-decoded and
 * normalised like a wikilink target. `null` when the URL is external or
 * cannot be decoded (which makes it external too).
 */
export function internalLinkFromUrl(url: string): string | null {
  if (!isInternalUrl(url)) return null;
  try {
    return normalizeLinktext(decodeURIComponent(url));
  } catch {
    return null;
  }
}

// Space, backslash and the control characters that would end or corrupt a
// link destination; everything else (`#`, `^`, parentheses) stays literal.
const URL_ENCODE = /[ \\\u0000\u0008\u000B\u000C\u000E-\u001F]/g;

/** Encodes link text for use as a Markdown-link destination. */
export function encodeLinkUrl(linktext: string): string {
  return linktext.replace(URL_ENCODE, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

/**
 * Default callout title: the type with its first letter upper-cased and
 * hyphens turned into spaces.
 */
export function defaultCalloutTitle(calloutType: string): string {
  const text = calloutType.replace(/-/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
