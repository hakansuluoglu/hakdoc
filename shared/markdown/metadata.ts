/**
 * `extractMetadata`: the `CachedMetadata` object `metadataCache.getFileCache`
 * returns for a note, field for field (design/compat/markdown.md section 6).
 */
import type {
  BlockCache,
  CachedMetadata,
  EmbedCache,
  FootnoteCache,
  FootnoteRefCache,
  FrontmatterLinkCache,
  HeadingCache,
  LinkCache,
  ListItemCache,
  ReferenceLinkCache,
  SectionCache,
  TagCache,
} from 'obsidian';
import { internalLinkFromUrl, parseWikilinkInner } from './links.ts';
import { parseMarkdown } from './parse.ts';
import type { BlockNode, InlineNode, ListItem, Loc, MarkdownTree, Pos, TableRow } from './types.ts';
import { parseYaml } from './yaml.ts';

/** `CachedMetadata` plus the internal version marker the reference always writes. */
export type NoteMetadata = CachedMetadata & { v: 1 };

/** One footnote that gets rendered, in numbering order. */
export interface RenderedFootnote {
  /** The definition's identifier, or `[inline<n>` for an inline footnote. */
  id: string;
  /** 0-based position in the footnote list (the rendered number minus one). */
  index: number;
  /** The definition or the inline footnote node. */
  node: BlockNode | InlineNode;
  /** How many references point at it (always 1 for an inline footnote). */
  references: number;
}

type Visitor = (node: InlineNode) => void;

function visitInlines(children: InlineNode[], visit: Visitor): void {
  for (const node of children) {
    visit(node);
    if ('children' in node) visitInlines(node.children, visit);
  }
}

/**
 * Calls `visit` for every inline node in document order. Block nesting is
 * walked with an explicit stack: its depth is unbounded in the input.
 */
function visitBlock(block: BlockNode, visit: Visitor): void {
  const stack: BlockNode[] = [block];
  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case 'paragraph':
      case 'heading':
      case 'comment':
        visitInlines(node.children, visit);
        break;
      case 'callout':
        visitInlines(node.title, visit);
        pushReversed(stack, node.children);
        break;
      case 'blockquote':
      case 'footnoteDefinition':
      case 'list':
      case 'listItem':
        pushReversed(stack, node.children);
        break;
      case 'table':
        for (const row of node.children as TableRow[]) {
          for (const cell of row.children) visitInlines(cell.children, visit);
        }
        break;
      default:
        break;
    }
  }
}

/** Queues `children` so that they come off the stack first to last. */
function pushReversed(stack: BlockNode[], children: readonly BlockNode[]): void {
  for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]!);
}

/**
 * The footnotes a note renders, numbered in order of first reference. A
 * reference without a definition and a definition without a reference are
 * both left out; every inline footnote counts.
 */
export function listFootnotes(tree: MarkdownTree): RenderedFootnote[] {
  const definitions = new Map<string, BlockNode>();
  for (const node of tree.children) {
    // A duplicate definition: the last one wins.
    if (node.type === 'footnoteDefinition') definitions.set(node.identifier, node);
  }
  const rendered: RenderedFootnote[] = [];
  const byId = new Map<string, RenderedFootnote>();
  for (const block of tree.children) {
    visitBlock(block, (node) => {
      if (node.type === 'inlineFootnote') {
        rendered.push({ id: '[inline' + rendered.length, index: rendered.length, node, references: 1 });
      } else if (node.type === 'footnoteReference') {
        const known = byId.get(node.identifier);
        if (known !== undefined) {
          known.references++;
          return;
        }
        const definition = definitions.get(node.identifier);
        if (definition === undefined) return;
        const entry = { id: node.identifier, index: rendered.length, node: definition, references: 1 };
        byId.set(node.identifier, entry);
        rendered.push(entry);
      }
    });
  }
  return rendered;
}

function textOf(children: InlineNode[]): string {
  let out = '';
  for (const node of children) {
    if ('value' in node) out += node.value;
    else if ('children' in node) out += textOf(node.children);
    else if (node.type === 'wikilink' || node.type === 'embed') out += node.displayText;
    else if (node.type === 'tag') out += node.tag;
    else if (node.type === 'image' || node.type === 'imageReference') out += node.alt;
  }
  return out;
}

const WIKILINK_VALUE = /^\[\[([^\]]+)]]$/;
const MARKDOWN_LINK_VALUE = /^\[([^\]]*)]\((.+)\)$/;

/** A link written as a whole frontmatter value, or `null`. */
function frontmatterLink(key: string, value: string): FrontmatterLinkCache | null {
  const wiki = WIKILINK_VALUE.exec(value);
  if (wiki !== null) {
    if (wiki[1]!.includes('[[')) return null;
    const { link, displayText } = parseWikilinkInner(wiki[1]!);
    return { key, link, original: value, displayText };
  }
  const markdown = MARKDOWN_LINK_VALUE.exec(value);
  if (markdown !== null) {
    let url = markdown[2]!;
    if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1);
    const link = internalLinkFromUrl(url);
    if (link !== null) return { key, link, original: value, displayText: markdown[1]! };
  }
  return null;
}

function collectFrontmatterLinks(value: unknown, key: string, out: FrontmatterLinkCache[]): void {
  if (typeof value === 'string') {
    const link = frontmatterLink(key, value);
    if (link !== null) out.push(link);
  } else if (Array.isArray(value)) {
    value.forEach((entry, index) => collectFrontmatterLinks(entry, key === '' ? String(index) : `${key}.${index}`, out));
  } else if (value !== null && typeof value === 'object') {
    for (const [name, entry] of Object.entries(value)) {
      collectFrontmatterLinks(entry, key === '' ? name : `${key}.${name}`, out);
    }
  }
}

/** Parses frontmatter text into a plain mapping, or `null` when it is not one. */
function parseFrontmatterMapping(yaml: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    // A lone CR ends a line for the tokeniser (and for every position reported here), but
    // not for the YAML parser: without this, a note with CR line endings loses its frontmatter.
    value = parseYaml(yaml.includes('\r') ? yaml.replace(/\r(?!\n)/g, '\n') : yaml);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Source text of a heading between its markers, Markdown intact. */
function headingText(text: string, children: InlineNode[]): string {
  const first = children[0];
  const last = children[children.length - 1];
  if (first === undefined || last === undefined) return '';
  return text.slice(first.position.start.offset, last.position.end.offset).trim();
}

/** Builds the metadata object for an already parsed note. */
export function metadataFromTree(tree: MarkdownTree, text: string): NoteMetadata {
  const links: LinkCache[] = [];
  const embeds: EmbedCache[] = [];
  const tags: TagCache[] = [];
  const headings: HeadingCache[] = [];
  const footnotes: FootnoteCache[] = [];
  const footnoteRefs: FootnoteRefCache[] = [];
  const referenceLinks: ReferenceLinkCache[] = [];
  const sections: SectionCache[] = [];
  const listItems: ListItemCache[] = [];
  const itemBlocks: BlockCache[] = [];
  const blocks: Record<string, BlockCache> = {};
  let hasBlocks = false;
  let frontmatter: Record<string, unknown> | null = null;
  let frontmatterPosition: Pos | undefined;

  const defined = new Set<string>();
  for (const node of tree.children) {
    if (node.type === 'footnoteDefinition') defined.add(node.identifier);
  }
  // Index of the next rendered footnote; inline footnotes are named after theirs.
  let rendered = 0;
  const numbered = new Set<string>();

  const inline: Visitor = (node) => {
    switch (node.type) {
      case 'wikilink':
        links.push({ position: node.position, link: node.link, original: node.original, displayText: node.displayText });
        break;
      case 'embed':
        embeds.push({ position: node.position, link: node.link, original: node.original, displayText: node.displayText });
        break;
      case 'tag':
        tags.push({ position: node.position, tag: node.tag });
        break;
      case 'link': {
        const link = internalLinkFromUrl(node.url);
        if (link === null) break;
        const { start, end } = node.position;
        // Autolinks (`<https://...>`, bare URLs) are never internal, so a `[` always opens the source text.
        const original = text.slice(start.offset, end.offset);
        if (!original.startsWith('[')) break;
        links.push({ position: node.position, link, original, displayText: textOf(node.children) });
        break;
      }
      case 'image': {
        const link = internalLinkFromUrl(node.url);
        if (link === null) break;
        const { start, end } = node.position;
        embeds.push({ position: node.position, link, original: text.slice(start.offset, end.offset), displayText: node.alt });
        break;
      }
      case 'footnoteReference':
        if (!defined.has(node.identifier)) break;
        footnoteRefs.push({ position: node.position, id: node.identifier });
        if (!numbered.has(node.identifier)) {
          numbered.add(node.identifier);
          rendered++;
        }
        break;
      case 'inlineFootnote': {
        // The position is the footnote's content, without `^[` and `]`.
        const { start, end } = node.position;
        const position: Pos = {
          start: { line: start.line, col: start.col + 2, offset: start.offset + 2 },
          end: { line: end.line, col: end.col - 1, offset: end.offset - 1 },
        };
        footnotes.push({ position, id: '[inline' + rendered });
        rendered++;
        break;
      }
      default:
        break;
    }
  };

  function listItem(item: ListItem, parent: number): void {
    // An item's own extent stops where its first nested list starts.
    let end = item.position.end;
    const nested = item.children.findIndex((child) => child.type === 'list');
    if (nested > 0) end = item.children[nested - 1]!.position.end;
    else if (nested === 0) end = item.children[0]!.position.start;
    const entry: ListItemCache = { position: { start: item.position.start, end }, parent };
    if (item.task !== undefined) entry.task = item.task;
    if (item.blockId !== undefined) {
      entry.id = item.blockId;
      itemBlocks.push({ position: entry.position, id: item.blockId });
    }
    listItems.push(entry);
  }

  /**
   * Walks a block in document order. `parent` is the line of the enclosing
   * list item, or -1 outside any item. An explicit stack keeps deeply nested
   * quotes and lists from overflowing the call stack.
   */
  function block(top: BlockNode): void {
    const stack: Array<{ node: BlockNode; parent: number }> = [{ node: top, parent: -1 }];
    while (stack.length > 0) {
      const { node, parent } = stack.pop()!;
      switch (node.type) {
        case 'paragraph':
        case 'heading':
        case 'comment':
          visitInlines(node.children, inline);
          break;
        case 'callout':
          visitInlines(node.title, inline);
          queue(node.children, parent);
          break;
        case 'blockquote':
        case 'footnoteDefinition':
          queue(node.children, parent);
          break;
        case 'list': {
          // Top-level items carry the negated line of their list; a list on line 0 uses -1.
          const line = node.position.start.line;
          queue(node.children, parent >= 0 ? parent : line === 0 ? -1 : -line);
          break;
        }
        case 'listItem':
          listItem(node, parent);
          queue(node.children, node.position.start.line);
          break;
        case 'table':
          for (const row of node.children) {
            for (const cell of row.children) visitInlines(cell.children, inline);
          }
          break;
        default:
          break;
      }
    }

    function queue(children: readonly BlockNode[], parent: number): void {
      for (let index = children.length - 1; index >= 0; index--) stack.push({ node: children[index]!, parent });
    }
  }

  for (const node of tree.children) {
    const section: SectionCache = { type: node.type, position: node.position };
    if (node.blockId !== undefined) {
      section.id = node.blockId;
      blocks[node.blockId.toLowerCase()] = { position: node.position, id: node.blockId };
      hasBlocks = true;
    }
    sections.push(section);
    switch (node.type) {
      case 'yaml':
        frontmatter = parseFrontmatterMapping(node.value);
        if (frontmatter !== null) frontmatterPosition = node.position;
        break;
      case 'heading':
        // Only top-level headings are headings of the note.
        headings.push({ position: node.position, heading: headingText(text, node.children), level: node.depth });
        break;
      case 'footnoteDefinition':
        footnotes.push({ position: node.position, id: node.identifier });
        break;
      case 'definition':
        referenceLinks.push({ position: node.position, id: node.identifier, link: node.url });
        break;
      default:
        break;
    }
    block(node);
  }

  // Section ids come first, list item ids after them.
  for (const entry of itemBlocks) {
    blocks[entry.id.toLowerCase()] = entry;
    hasBlocks = true;
  }

  if (rendered > 0) {
    // The rendered footnote list leaves two zero-width artefacts behind the last block.
    // Counted by hand: a regular expression anchored at the end retries every run of blank lines.
    let length = text.length;
    while (length > 0 && (text.charCodeAt(length - 1) === 10 || text.charCodeAt(length - 1) === 13)) length--;
    let line = 0;
    for (let index = 0; index < length; index++) {
      const code = text.charCodeAt(index);
      if (code === 10 || (code === 13 && text.charCodeAt(index + 1) !== 10)) line++;
    }
    const at: Loc = { line: line + 1, col: 0, offset: length };
    sections.push({ type: 'text', position: { start: at, end: at } });
    sections.push({ type: 'element', position: { start: { ...at }, end: { ...at } } });
  }

  // Insertion order follows the reference's own output.
  const out: CachedMetadata & { v?: 1 } = {};
  if (links.length > 0) out.links = links;
  if (embeds.length > 0) out.embeds = embeds;
  if (tags.length > 0) out.tags = tags;
  if (headings.length > 0) out.headings = headings;
  if (footnotes.length > 0) out.footnotes = footnotes;
  if (footnoteRefs.length > 0) out.footnoteRefs = footnoteRefs;
  if (referenceLinks.length > 0) out.referenceLinks = referenceLinks;
  if (sections.length > 0) out.sections = sections;
  if (listItems.length > 0) out.listItems = listItems;
  if (hasBlocks) out.blocks = blocks;
  out.v = 1;
  if (frontmatter !== null) {
    const frontmatterLinks: FrontmatterLinkCache[] = [];
    collectFrontmatterLinks(frontmatter, '', frontmatterLinks);
    out.frontmatter = frontmatter;
    out.frontmatterPosition = frontmatterPosition;
    out.frontmatterLinks = frontmatterLinks;
  }
  return out as NoteMetadata;
}

/**
 * Parses a note and returns its metadata exactly as `getFileCache` reports
 * it: empty collections are left out and `v` is always 1.
 */
export function extractMetadata(text: string): NoteMetadata {
  return metadataFromTree(parseMarkdown(text), text);
}
