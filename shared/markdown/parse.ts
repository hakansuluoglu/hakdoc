/**
 * `parseMarkdown`: text in, Obsidian-flavoured mdast-shaped tree out.
 *
 * micromark tokenises (CommonMark + GFM tables / strikethrough / footnote
 * definitions / literal autolinks + frontmatter + the Obsidian constructs in
 * syntax.ts), mdast-util-from-markdown builds the tree, and a single pass
 * afterwards rewrites positions into Obsidian's `Pos` and applies the rules
 * that depend on block structure: callouts, block ids and task items.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { CompileContext, Extension as CompileExtension, Options, Token } from 'mdast-util-from-markdown';
import { frontmatter } from 'micromark-extension-frontmatter';
import { gfmAutolinkLiteral } from 'micromark-extension-gfm-autolink-literal';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import { gfmTable } from 'micromark-extension-gfm-table';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import { parseEmbedDisplay, parseWikilinkInner } from './links.ts';
import { obsidianSyntax } from './syntax.ts';
import type { Loc, MarkdownTree, Pos } from './types.ts';

// ---------------------------------------------------------- tree building ---

interface RawPoint {
  line: number;
  column: number;
  offset: number;
}

/**
 * A node while it is being finished: built by the compiler with unist
 * positions, mutated in place into the documented node types.
 */
interface WorkNode {
  type: string;
  position: Pos;
  children: WorkNode[];
  value: string;
  blockId?: string;
  [field: string]: unknown;
}

function open(context: CompileContext, node: object, token: Token): void {
  context.enter(node as never, token);
}

function close(this: CompileContext, token: Token): void {
  this.exit(token);
}

function top(context: CompileContext): Record<string, unknown> {
  return context.stack[context.stack.length - 1] as unknown as Record<string, unknown>;
}

function parent(type: string) {
  return function (this: CompileContext, token: Token): void {
    open(this, { type, children: [] }, token);
  };
}

const EDGE_EOL = /^(\r?\n|\r)|(\r?\n|\r)$/g;

const compileExtension: CompileExtension = {
  canContainEols: ['delete', 'highlight', 'comment'],
  enter: {
    wikilink(token) {
      const original = this.sliceSerialize(token);
      open(this, { type: 'wikilink', ...parseWikilinkInner(original.slice(2, -2)), original }, token);
    },
    embed(token) {
      const original = this.sliceSerialize(token);
      const parsed = parseWikilinkInner(original.slice(3, -2));
      open(this, { type: 'embed', ...parsed, original, ...parseEmbedDisplay(parsed.alias, parsed.link) }, token);
    },
    tag(token) {
      open(this, { type: 'tag', tag: this.sliceSerialize(token) }, token);
    },
    inlineMath(token) {
      const raw = this.sliceSerialize(token);
      const size = raw.startsWith('$$') ? 2 : 1;
      open(this, { type: 'inlineMath', value: raw.slice(size, -size), display: size === 2 }, token);
    },
    footnoteReference(token) {
      const label = this.sliceSerialize(token).slice(2, -1);
      open(this, { type: 'footnoteReference', identifier: normalizeIdentifier(label).toLowerCase(), label }, token);
    },
    highlight: parent('highlight'),
    strikethrough: parent('delete'),
    inlineComment: parent('inlineComment'),
    commentFlow: parent('comment'),
    inlineFootnote: parent('inlineFootnote'),
    gfmFootnoteDefinition(token) {
      open(this, { type: 'footnoteDefinition', identifier: '', label: '', children: [] }, token);
    },
    gfmFootnoteDefinitionLabelString() {
      this.buffer();
    },
    table(token) {
      const align = (token._align ?? []).map((value) => (value === 'none' ? null : value));
      open(this, { type: 'table', align, children: [] }, token);
    },
    tableRow: parent('tableRow'),
    tableHeader: parent('tableCell'),
    tableData: parent('tableCell'),
    literalAutolink(token) {
      open(this, { type: 'link', title: null, url: '', children: [] }, token);
    },
    literalAutolinkEmail(token) {
      this.config.enter.autolinkProtocol!.call(this, token);
    },
    literalAutolinkHttp(token) {
      this.config.enter.autolinkProtocol!.call(this, token);
    },
    literalAutolinkWww(token) {
      this.config.enter.autolinkProtocol!.call(this, token);
    },
    yaml(token) {
      open(this, { type: 'yaml', value: '' }, token);
    },
    mathFlow(token) {
      open(this, { type: 'math', meta: null, value: '' }, token);
    },
    mathFlowFenceMeta() {
      this.buffer();
    },
    mathFlowValue(token) {
      this.config.enter.data!.call(this, token);
    },
  },
  exit: {
    wikilink: close,
    embed: close,
    tag: close,
    inlineMath: close,
    footnoteReference: close,
    highlight: close,
    strikethrough: close,
    inlineComment: close,
    commentFlow: close,
    inlineFootnote: close,
    gfmFootnoteDefinition: close,
    gfmFootnoteDefinitionLabelString(token) {
      const label = this.resume();
      const node = top(this);
      node.label = label;
      node.identifier = normalizeIdentifier(this.sliceSerialize(token)).toLowerCase();
    },
    table: close,
    tableRow: close,
    tableHeader: close,
    tableData: close,
    literalAutolink: close,
    literalAutolinkEmail(token) {
      this.config.exit.autolinkEmail!.call(this, token);
    },
    literalAutolinkHttp(token) {
      this.config.exit.autolinkProtocol!.call(this, token);
    },
    literalAutolinkWww(token) {
      this.config.exit.data!.call(this, token);
      top(this).url = 'http://' + this.sliceSerialize(token);
    },
    yaml: close,
    mathFlowFenceMeta() {
      const meta = this.resume();
      top(this).meta = meta;
    },
    mathFlowFence() {
      const data = this.data as { mathFlowInside?: boolean };
      // Only the opening fence starts the value buffer.
      if (data.mathFlowInside) return;
      this.buffer();
      data.mathFlowInside = true;
    },
    mathFlowValue(token) {
      this.config.exit.data!.call(this, token);
    },
    mathFlow(token) {
      const value = this.resume().replace(EDGE_EOL, '');
      top(this).value = value;
      this.exit(token);
      (this.data as { mathFlowInside?: boolean }).mathFlowInside = undefined;
    },
    // Replaces the stock handler: a soft line break becomes its own node
    // instead of a newline inside a text value, so every text node stays on
    // one line and maps onto the source without guessing at container prefixes.
    lineEnding(token) {
      const context = this.stack[this.stack.length - 1]!;
      if (this.data.atHardBreak) {
        const siblings = (context as unknown as WorkNode).children;
        const tail = siblings[siblings.length - 1] as unknown as { position: { end: RawPoint } };
        tail.position.end = { line: token.end.line, column: token.end.column, offset: token.end.offset };
        this.data.atHardBreak = undefined;
        return;
      }
      if (this.data.setextHeadingSlurpLineEnding) return;
      if (context.type === 'fragment') {
        this.config.enter.data!.call(this, token);
        this.config.exit.data!.call(this, token);
        return;
      }
      if (this.config.canContainEols.includes(context.type)) {
        open(this, { type: 'eol', value: '\n' }, token);
        this.exit(token);
      }
    },
  },
};

const OPTIONS: Options = {
  extensions: [
    frontmatter(),
    gfmTable(),
    gfmStrikethrough({ singleTilde: false }),
    gfmAutolinkLiteral(),
    // Only the definition half: references are tokenised by our own
    // construct, which does not require a definition to exist.
    { document: gfmFootnote().document },
    obsidianSyntax(),
  ],
  mdastExtensions: [compileExtension],
};

// ------------------------------------------------------------- finishing ---

/** Start offset of every line. CR, LF and CRLF each end a line, as in the tokeniser. */
function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 10) {
      starts.push(index + 1);
    } else if (code === 13) {
      if (text.charCodeAt(index + 1) === 10) index++;
      starts.push(index + 1);
    }
  }
  return starts;
}

const BLOCK_ID = /(?:^|\s)\^([A-Za-z0-9-]+)$/;
const TASK = /^\[(.)\][ \t]/u;
const CALLOUT = /^\[!([^\]]*)\]([+-]?)([ \t]+|$)/;
const YAML_OPEN = /^---[ \t]*(?:\r?\n|\r)?/;
const YAML_CLOSE = /(?:\r?\n|\r)?---[ \t]*$/;

/** Who receives a block id found while walking: the top-level block, or the enclosing list item. */
interface Owner {
  section: WorkNode | null;
  item: WorkNode | null;
}

function isSoftBreak(node: WorkNode): boolean {
  return node.type === 'text' && node.value === '\n';
}

function finish(root: WorkNode, text: string, shift: number): void {
  const starts = lineStartsOf(shift === 0 ? text : text.slice(shift));
  // With a byte-order mark the tokeniser's offsets are one short; line 0 still starts at 0.
  if (shift !== 0) for (let index = 1; index < starts.length; index++) starts[index]! += shift;

  function loc(point: RawPoint): Loc {
    const line = point.line - 1;
    const offset = point.offset + shift;
    return { line, col: offset - starts[line]!, offset };
  }

  function convert(node: WorkNode): void {
    const raw = node.position as unknown as { start: RawPoint; end: RawPoint };
    node.position = { start: loc(raw.start), end: loc(raw.end) };
  }

  function back(end: Loc, count: number): Loc {
    return { line: end.line, col: end.col - count, offset: end.offset - count };
  }

  function forward(start: Loc, count: number): Loc {
    return { line: start.line, col: start.col + count, offset: start.offset + count };
  }

  function inlines(children: WorkNode[]): void {
    for (const node of children) {
      convert(node);
      if (node.type === 'eol') node.type = 'text';
      else if (node.children !== undefined) inlines(node.children);
    }
  }

  /** The id written at the very end of an inline run, or `null`. */
  function blockIdOf(children: WorkNode[]): string | null {
    const last = children[children.length - 1];
    if (last === undefined || last.type !== 'text') return null;
    const match = BLOCK_ID.exec(last.value);
    if (match === null) return null;
    const id = match[1]!;
    if (match.index === 0 && match[0].length === id.length + 1) {
      // Nothing but `^id` in this text node: fine alone or on a line of its own, not glued to a token.
      const before = children[children.length - 2];
      if (before !== undefined && !isSoftBreak(before) && before.type !== 'break') return null;
    }
    const end = last.position.end.offset;
    const start = end - id.length - 1;
    // The value has escapes resolved; make sure the source really reads `^id` here.
    if (text.slice(start, end) !== '^' + id || text.charCodeAt(start - 1) === 92) return null;
    return id;
  }

  function stripBlockId(children: WorkNode[], id: string): void {
    const last = children[children.length - 1]!;
    const end = last.position.end;
    const start = back(end, id.length + 1);
    last.value = last.value.slice(0, -(id.length + 1));
    if (last.value === '') children.pop();
    else last.position = { start: last.position.start, end: start };
    children.push({ type: 'blockId', id, position: { start, end } } as unknown as WorkNode);
  }

  function claimBlockId(node: WorkNode, container: WorkNode, index: number, owner: Owner): void {
    const id = blockIdOf(node.children);
    if (id === null) return;
    if (owner.item !== null) {
      // In a list only the end of an item's first paragraph names the item.
      if (container !== owner.item || index !== 0) return;
      owner.item.blockId = id;
    } else if (owner.section !== null) {
      owner.section.blockId = id;
    } else {
      return;
    }
    stripBlockId(node.children, id);
  }

  function taskOf(item: WorkNode): void {
    item.checked = null;
    const first = item.children[0];
    if (first === undefined || first.type !== 'paragraph') return;
    const head = first.children[0];
    if (head === undefined || head.type !== 'text') return;
    const match = TASK.exec(head.value);
    if (match === null) return;
    const size = match[0].length;
    if (head.value.length === size) {
      // `[ ] ` must be followed by some content on its line.
      const next = first.children[1];
      if (next === undefined || isSoftBreak(next) || next.type === 'break' || next.type === 'blockId') return;
    }
    const start = head.position.start;
    if (text.slice(start.offset, start.offset + size) !== match[0]) return;
    item.task = match[1];
    item.checked = match[1] !== ' ';
    head.value = head.value.slice(size);
    if (head.value === '') first.children.shift();
    else head.position = { start: forward(start, size), end: head.position.end };
  }

  function calloutOf(node: WorkNode): void {
    const first = node.children[0];
    if (first === undefined || first.type !== 'paragraph') return;
    if (first.position.start.line !== node.position.start.line) return;
    const head = first.children[0];
    if (head === undefined || head.type !== 'text') return;
    const match = CALLOUT.exec(head.value);
    if (match === null) return;
    const size = match[0].length;
    if (match[3] === '') {
      // `[!note]` directly followed by an inline token is not at the end of its line.
      const next = first.children[1];
      if (next !== undefined && !isSoftBreak(next) && next.type !== 'break' && next.type !== 'blockId') return;
    }
    const start = head.position.start;
    if (text.slice(start.offset, start.offset + size) !== match[0]) return;
    const spec = match[1]!;
    const pipe = spec.indexOf('|');
    const calloutType = (pipe === -1 ? spec : spec.slice(0, pipe)).trim().toLowerCase().replace(/\s+/g, '-');
    if (calloutType === '') return;

    const kids = first.children;
    let cut = -1;
    for (let index = 1; index < kids.length; index++) {
      const kid = kids[index]!;
      if (isSoftBreak(kid) || kid.type === 'break') {
        cut = index;
        break;
      }
    }
    const title = cut === -1 ? kids : kids.slice(0, cut);
    const rest = cut === -1 ? [] : kids.slice(cut + 1);
    head.value = head.value.slice(size);
    if (head.value === '') title.shift();
    else head.position = { start: forward(start, size), end: head.position.end };

    if (rest.length === 0) {
      node.children.shift();
    } else {
      first.children = rest;
      first.position = { start: rest[0]!.position.start, end: first.position.end };
    }
    node.type = 'callout';
    node.calloutType = calloutType;
    node.fold = match[2];
    node.metadata = pipe === -1 ? '' : spec.slice(pipe + 1).trim();
    node.title = title;
  }

  function blocks(container: WorkNode, owner: Owner): void {
    const children = container.children;
    for (let index = 0; index < children.length; index++) {
      const node = children[index]!;
      convert(node);
      block(node, container, index, owner);
    }
  }

  function block(node: WorkNode, container: WorkNode, index: number, owner: Owner): void {
    switch (node.type) {
      case 'paragraph':
      case 'heading':
        inlines(node.children);
        claimBlockId(node, container, index, owner);
        break;
      case 'comment':
        inlines(node.children);
        trimOpenEnd(node);
        break;
      case 'math':
        trimOpenEnd(node);
        break;
      case 'blockquote':
      case 'footnoteDefinition':
        blocks(node, owner);
        if (node.type === 'blockquote') calloutOf(node);
        break;
      case 'list': {
        for (const item of node.children) {
          convert(item);
          blocks(item, { section: owner.section, item });
          taskOf(item);
        }
        break;
      }
      case 'table':
        for (const row of node.children) {
          convert(row);
          for (const cell of row.children) {
            convert(cell);
            inlines(cell.children);
            if (owner.item === null) claimBlockId(cell, row, -1, owner);
          }
        }
        break;
      case 'yaml': {
        const { start, end } = node.position;
        node.value = text.slice(start.offset, end.offset).replace(YAML_OPEN, '').replace(YAML_CLOSE, '');
        break;
      }
      case 'code':
        indentedStart(node);
        break;
      default:
        break;
    }
  }

  /** An unclosed fence runs to the end of its container; its position stops at the last character. */
  function trimOpenEnd(node: WorkNode): void {
    const end = node.position.end;
    if (end.col !== 0 || end.line === node.position.start.line) return;
    let offset = starts[end.line]! - 1;
    if (text.charCodeAt(offset) === 10 && text.charCodeAt(offset - 1) === 13) offset--;
    const line = end.line - 1;
    node.position = { start: node.position.start, end: { line, col: offset - starts[line]!, offset } };
  }

  /** Indented code is reported from the start of its line, indentation included. */
  function indentedStart(node: WorkNode): void {
    const start = node.position.start;
    const first = text.charCodeAt(start.offset);
    if (first === 96 || first === 126 || start.col === 0) return;
    node.position = { start: { line: start.line, col: 0, offset: starts[start.line]! }, end: node.position.end };
  }

  convert(root);
  const kept: WorkNode[] = [];
  const children = root.children;
  for (let index = 0; index < children.length; index++) {
    const node = children[index]!;
    convert(node);
    block(node, root, index, { section: node, item: null });
    // A paragraph that is only `^id` names the block before it and is not a block itself.
    if (
      node.type === 'paragraph' &&
      node.children.length === 1 &&
      node.children[0]!.type === 'blockId' &&
      kept.length > 0
    ) {
      kept[kept.length - 1]!.blockId = node.blockId;
      continue;
    }
    kept.push(node);
  }
  root.children = kept;
}

/**
 * Parses Obsidian-flavoured Markdown.
 *
 * The root's children are the document's top-level blocks: each one is a
 * reading-view section and one `CachedMetadata.sections` entry.
 */
export function parseMarkdown(text: string): MarkdownTree {
  // The tokeniser skips a byte-order mark without counting it.
  const shift = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const root = fromMarkdown(text, OPTIONS) as unknown as WorkNode;
  finish(root, text, shift);
  return root as unknown as MarkdownTree;
}
