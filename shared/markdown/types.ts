import type { Loc, Pos } from 'obsidian';

export type { Loc, Pos };

/**
 * The tree `parseMarkdown` returns. It is mdast-shaped (same node type names
 * and fields wherever mdast has the construct) with two deliberate
 * differences:
 *
 * - `position` is an Obsidian `Pos`: `{ start, end }` of `{ line, col, offset }`,
 *   all 0-based, counted in UTF-16 code units, `end` exclusive.
 * - Obsidian's own syntax has dedicated node types, documented in README.md.
 */
export interface MarkdownTree {
  type: 'root';
  /** The top-level blocks: reading-view sections and `CachedMetadata.sections`, one to one. */
  children: BlockNode[];
  position: Pos;
}

interface NodeBase {
  position: Pos;
}

/** Fields shared by every block that can carry a `^block-id`. */
interface BlockBase extends NodeBase {
  /** Block id attached to this block, original spelling, without the caret. */
  blockId?: string;
}

// ---------------------------------------------------------------- blocks ---

export interface Yaml extends BlockBase {
  type: 'yaml';
  /** Text between the two `---` fences, without them. */
  value: string;
}

export interface Heading extends BlockBase {
  type: 'heading';
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  children: InlineNode[];
}

export interface Paragraph extends BlockBase {
  type: 'paragraph';
  children: InlineNode[];
}

export interface List extends BlockBase {
  type: 'list';
  ordered: boolean;
  /** First number of an ordered list, `null` for bullets. */
  start: number | null;
  /** Loose list: items are separated by blank lines. */
  spread: boolean;
  children: ListItem[];
}

export interface ListItem extends BlockBase {
  type: 'listItem';
  spread: boolean;
  /** `null` when the item is not a task; otherwise whether the status is anything but a space. */
  checked: boolean | null;
  /** The task status character exactly as written (`' '`, `'x'`, `'/'`, ...). Absent on non-tasks. */
  task?: string;
  children: BlockNode[];
}

export interface Blockquote extends BlockBase {
  type: 'blockquote';
  children: BlockNode[];
}

export interface Callout extends BlockBase {
  type: 'callout';
  /** Lower-cased, trimmed, spaces turned into hyphens (`data-callout`). */
  calloutType: string;
  /** `'+'` foldable and open, `'-'` foldable and collapsed, `''` not foldable. */
  fold: '' | '+' | '-';
  /** Text after the pipe in `[!type|metadata]`, `''` when absent (`data-callout-metadata`). */
  metadata: string;
  /** Inline content of the title; empty when the default title applies (see `defaultCalloutTitle`). */
  title: InlineNode[];
  /** The body blocks. */
  children: BlockNode[];
}

export interface Code extends BlockBase {
  type: 'code';
  /** First word of the info string as written (not lower-cased), `null` when absent or indented. */
  lang: string | null;
  /** Rest of the info string, `null` when absent. */
  meta: string | null;
  value: string;
}

export interface Table extends BlockBase {
  type: 'table';
  align: Array<'left' | 'right' | 'center' | null>;
  /** The first row is the header row. */
  children: TableRow[];
}

export interface TableRow extends NodeBase {
  type: 'tableRow';
  children: TableCell[];
}

export interface TableCell extends NodeBase {
  type: 'tableCell';
  children: InlineNode[];
}

export interface Html extends BlockBase {
  type: 'html';
  value: string;
}

export interface ThematicBreak extends BlockBase {
  type: 'thematicBreak';
}

export interface Math extends BlockBase {
  type: 'math';
  /** Text after the opening `$$` on its line, `null` when absent. */
  meta: string | null;
  value: string;
}

/** A `%% ... %%` block. Renders as nothing; its inline content is still indexed. */
export interface Comment extends BlockBase {
  type: 'comment';
  children: InlineNode[];
}

export interface FootnoteDefinition extends BlockBase {
  type: 'footnoteDefinition';
  /** Normalised (case-folded) label used to match references. */
  identifier: string;
  /** Label as written. */
  label: string;
  children: BlockNode[];
}

export interface Definition extends BlockBase {
  type: 'definition';
  identifier: string;
  label: string;
  /** Destination with escapes resolved but still percent-encoded. */
  url: string;
  title: string | null;
}

export type BlockNode =
  | Yaml
  | Heading
  | Paragraph
  | List
  | ListItem
  | Blockquote
  | Callout
  | Code
  | Table
  | Html
  | ThematicBreak
  | Math
  | Comment
  | FootnoteDefinition
  | Definition;

// --------------------------------------------------------------- inlines ---

export interface Text extends NodeBase {
  type: 'text';
  /** A soft line break is always its own node with the value `'\n'`. */
  value: string;
}

export interface Emphasis extends NodeBase {
  type: 'emphasis';
  children: InlineNode[];
}

export interface Strong extends NodeBase {
  type: 'strong';
  children: InlineNode[];
}

export interface Delete extends NodeBase {
  type: 'delete';
  children: InlineNode[];
}

/** `==text==`. */
export interface Highlight extends NodeBase {
  type: 'highlight';
  children: InlineNode[];
}

export interface InlineCode extends NodeBase {
  type: 'inlineCode';
  value: string;
}

/** `$x$` (`display: false`) or `$$x$$` written inside a paragraph (`display: true`). */
export interface InlineMath extends NodeBase {
  type: 'inlineMath';
  value: string;
  display: boolean;
}

/** Hard line break (two trailing spaces or a trailing backslash). */
export interface Break extends NodeBase {
  type: 'break';
}

export interface Link extends NodeBase {
  type: 'link';
  /** Destination with escapes resolved but still percent-encoded. See `internalLinkFromUrl`. */
  url: string;
  title: string | null;
  children: InlineNode[];
}

export interface Image extends NodeBase {
  type: 'image';
  url: string;
  title: string | null;
  alt: string;
}

export interface LinkReference extends NodeBase {
  type: 'linkReference';
  identifier: string;
  label: string;
  referenceType: 'shortcut' | 'collapsed' | 'full';
  children: InlineNode[];
}

export interface ImageReference extends NodeBase {
  type: 'imageReference';
  identifier: string;
  label: string;
  referenceType: 'shortcut' | 'collapsed' | 'full';
  alt: string;
}

/** `[^id]`. Emitted whether or not a definition exists. */
export interface FootnoteReference extends NodeBase {
  type: 'footnoteReference';
  identifier: string;
  label: string;
}

/** `^[text]`. */
export interface InlineFootnote extends NodeBase {
  type: 'inlineFootnote';
  children: InlineNode[];
}

export interface InlineHtml extends NodeBase {
  type: 'html';
  value: string;
}

/** `[[target#subpath|alias]]`. */
export interface Wikilink extends NodeBase {
  type: 'wikilink';
  /** Normalised target including the subpath: what `LinkCache.link` holds. */
  link: string;
  /** Text after the first pipe, trimmed; `null` when there is no pipe. */
  alias: string | null;
  /** The alias when given, otherwise the target with `#` shown as ` > `. Literal text, never Markdown. */
  displayText: string;
  /** Exact source text. */
  original: string;
}

/** `![[target#subpath|alias-or-size]]`. */
export interface Embed extends NodeBase {
  type: 'embed';
  link: string;
  alias: string | null;
  displayText: string;
  original: string;
  /** `alt` attribute: the alias without a trailing size, or the target. */
  alt: string;
  width?: number;
  /** Present only when given and non-zero. */
  height?: number;
}

/** `#tag`. */
export interface Tag extends NodeBase {
  type: 'tag';
  /** Including the `#`, case kept. */
  tag: string;
}

/** `%%text%%` on one line. Renders as nothing; its content is still indexed. */
export interface InlineComment extends NodeBase {
  type: 'inlineComment';
  children: InlineNode[];
}

/** The `^id` text at the end of a block. Renders as nothing. */
export interface BlockId extends NodeBase {
  type: 'blockId';
  id: string;
}

export type InlineNode =
  | Text
  | Emphasis
  | Strong
  | Delete
  | Highlight
  | InlineCode
  | InlineMath
  | Break
  | Link
  | Image
  | LinkReference
  | ImageReference
  | FootnoteReference
  | InlineFootnote
  | InlineHtml
  | Wikilink
  | Embed
  | Tag
  | InlineComment
  | BlockId;

export type MarkdownNode = MarkdownTree | BlockNode | TableRow | TableCell | InlineNode;

/** The closed set of `SectionCache.type` values a top-level block can have. */
export type SectionType =
  | 'yaml'
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'blockquote'
  | 'callout'
  | 'code'
  | 'table'
  | 'html'
  | 'thematicBreak'
  | 'math'
  | 'comment'
  | 'footnoteDefinition'
  | 'definition';
