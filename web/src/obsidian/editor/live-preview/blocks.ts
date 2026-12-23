// Block-level Live Preview (design/compat/editor.md §7.3): whole lines replaced by a widget while
// they are not "touched". Block decorations change the vertical layout, so they come from a state
// field; the field scans the syntax tree's line classes for the constructs.
import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { lineClassNodeProp, tokenClassNodeProp } from '../cm/stream-language';
import { isComposing, isTouched, livePreviewFlags, type LivePreviewFlags } from './state';
import { EmbedWidget, HtmlWidget, MathWidget, RenderedBlockWidget, codeBlockProcessor, isImagePath, type LivePreviewHost } from './widgets';

export type BlockKind = 'frontmatter' | 'callout' | 'table' | 'math' | 'code' | 'html' | 'embed';

export interface Block {
  kind: BlockKind;
  /** Start of the first line. */
  from: number;
  /** End of the last line. */
  to: number;
  /** Fence language (code), link text (embed). */
  detail: string;
}

/** What the block layer asks its host beyond the widget needs. */
export interface BlockHost extends LivePreviewHost {
  /** Whether the frontmatter is edited elsewhere (the properties editor) and therefore hidden here. */
  hidesFrontmatter?(): boolean;
}

class EmptyWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.contentEditable = 'false';
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

const EMBED_LINE = /^\s*!\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]\s*$/;

function frontmatterBlock(doc: Text): Block | null {
  if (doc.line(1).text != '---') return null;
  for (let n = 2; n <= doc.lines; n++) {
    if (doc.line(n).text == '---') return { kind: 'frontmatter', from: 0, to: doc.line(n).to, detail: '' };
  }
  return null;
}

/** Every block construct of the parsed part of the document, in document order. */
export function findBlocks(state: EditorState, host: BlockHost): Block[] {
  const { doc } = state;
  const tree = syntaxTree(state);
  const blocks: Block[] = [];
  const frontmatter = host.hidesFrontmatter?.() ? frontmatterBlock(doc) : null;
  if (frontmatter) blocks.push(frontmatter);

  // The block being collected, if any, and the line it currently ends on.
  let open: Block | null = null;
  let openLine = -1; // number of the last line that belongs to `open`
  let htmlFrom = -1; // start of an HTML block whose end token has not been seen
  const close = (): void => {
    if (open) blocks.push(open);
    open = null;
  };

  tree.iterate({
    enter(node) {
      const type = node.type;
      const lineClasses = type.prop(lineClassNodeProp);
      if (lineClasses) {
        const line = doc.lineAt(node.from);
        const n = line.number;
        if (open && n > openLine + 1) close();
        if (lineClasses.includes('HyperMD-codeblock')) {
          if (lineClasses.includes('HyperMD-codeblock-begin')) {
            close();
            const lang = /^\s*(?:`{3,}|~{3,})\s*([^\s`]*)/.exec(line.text)?.[1] ?? '';
            // Only blocks a processor is registered for become widgets.
            if (codeBlockProcessor(lang)) {
              open = { kind: 'code', from: line.from, to: line.to, detail: lang };
              openLine = n;
            }
          } else if (open && open.kind == 'code') {
            open.to = line.to;
            openLine = n;
            if (lineClasses.includes('HyperMD-codeblock-end')) close();
          }
          return false;
        }
        if (lineClasses.includes('HyperMD-math')) {
          if (open && open.kind == 'math') {
            open.to = line.to;
            openLine = n;
            // The closing delimiter ends the block; the next `$$` line starts another one.
            if (/^\s*\$\$\s*$/.test(line.text) || /\$\$\s*$/.test(line.text)) close();
          } else {
            close();
            open = { kind: 'math', from: line.from, to: line.to, detail: '' };
            openLine = n;
            // `$$ x $$` on a single line.
            if (/^\s*\$\$.+\$\$\s*$/.test(line.text)) close();
          }
          return false;
        }
        if (lineClasses.includes('HyperMD-table-row')) {
          if (open && open.kind == 'table' && !/HyperMD-table-row-0(?:\s|$)/.test(lineClasses)) {
            open.to = line.to;
            openLine = n;
          } else {
            close();
            open = { kind: 'table', from: line.from, to: line.to, detail: '' };
            openLine = n;
          }
          return false;
        }
        if (lineClasses.includes('HyperMD-quote')) {
          if (open && open.kind == 'callout') {
            open.to = line.to;
            openLine = n;
          } else if (lineClasses.includes('HyperMD-callout') && /^\s{0,3}>\s*\[!/.test(line.text)) {
            close();
            open = { kind: 'callout', from: line.from, to: line.to, detail: '' };
            openLine = n;
          } else {
            close();
          }
          return false;
        }
        close();
        return false;
      }

      const tokenClasses = type.prop(tokenClassNodeProp);
      if (!tokenClasses) return;
      // Tokens directly under the document: lines without line classes.
      if (open && open.kind != 'html' && node.from > open.to) close();
      if (htmlFrom < 0 && tokenClasses.includes('hmd-html-begin')) {
        const line = doc.lineAt(node.from);
        if (/^\s{0,3}$/.test(line.text.slice(0, node.from - line.from))) {
          if (tokenClasses.includes('hmd-html-end')) {
            // Opened and closed by one token (a comment, a processing instruction).
            if (node.to == line.to) blocks.push({ kind: 'html', from: line.from, to: line.to, detail: '' });
          } else {
            htmlFrom = line.from;
          }
        }
      } else if (htmlFrom >= 0 && tokenClasses.includes('hmd-html-end')) {
        const line = doc.lineAt(node.to);
        const startLine = doc.lineAt(htmlFrom);
        // A block: it spans lines, or it is the whole line.
        if (line.number > startLine.number || (node.to == line.to && htmlFrom == line.from)) {
          if (node.to == line.to) blocks.push({ kind: 'html', from: htmlFrom, to: line.to, detail: '' });
        }
        htmlFrom = -1;
      } else if (tokenClasses.includes('formatting-embed')) {
        const line = doc.lineAt(node.from);
        const m = EMBED_LINE.exec(line.text);
        if (m && !isImagePath(m[1]!.split('#')[0]!)) {
          blocks.push({ kind: 'embed', from: line.from, to: line.to, detail: m[2] ? `${m[1]}|${m[2]}` : m[1]! });
        }
      }
      return false;
    },
  });
  close();
  blocks.sort((a, b) => a.from - b.from);
  return blocks;
}

const emptyBlock = Decoration.replace({ widget: new EmptyWidget(), block: true });

function decorate(state: EditorState, blocks: Block[], host: BlockHost, flags: LivePreviewFlags | undefined): DecorationSet {
  const { doc } = state;
  const out: Range<Decoration>[] = [];
  let covered = -1;
  for (const block of blocks) {
    if (block.from <= covered || block.to > doc.length) continue;
    covered = block.to;
    const touched = block.kind != 'frontmatter' && isTouched(state, block.from, block.to);
    if (block.kind == 'frontmatter') {
      out.push(emptyBlock.range(block.from, block.to));
      continue;
    }
    const source = doc.sliceString(block.from, block.to);
    if (block.kind == 'math') {
      const inner = source.replace(/^\s*\$\$/, '').replace(/\$\$\s*$/, '').trim();
      const widget = new MathWidget(inner, true);
      // Touched: the source lines show and the rendered block stays below them.
      if (touched) out.push(Decoration.widget({ widget, block: true, side: 1 }).range(block.to));
      else out.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
      continue;
    }
    if (block.kind == 'embed') {
      const [target, alias] = block.detail.split('|');
      const widget = new EmbedWidget(host, target!, alias ?? '', flags?.generation ?? 0);
      if (touched) out.push(Decoration.widget({ widget, block: true, side: 1 }).range(block.to));
      else out.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
      continue;
    }
    if (touched) continue;
    if (block.kind == 'html') {
      out.push(Decoration.replace({ widget: new HtmlWidget(source, true), block: true }).range(block.from, block.to));
    } else {
      // Quote markers of an indented callout or table are part of the Markdown the renderer gets.
      const widget = new RenderedBlockWidget(host, block.kind, source, block.detail);
      out.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
    }
  }
  return Decoration.set(out, true);
}

interface BlockState {
  blocks: Block[];
  decorations: DecorationSet;
  tree: unknown;
  flags: LivePreviewFlags | undefined;
  /** A rebuild was skipped (mouse down, composition) and is still due. */
  stale: boolean;
}

/** The block layer of one editor. */
export function blockLivePreview(host: BlockHost): Extension {
  const compute = (state: EditorState, previous: BlockState | null): BlockState => {
    const tree = syntaxTree(state);
    const flags = state.field(livePreviewFlags, false);
    const blocks = previous && previous.tree == tree && previous.flags?.generation == flags?.generation ? previous.blocks : findBlocks(state, host);
    return { blocks, decorations: decorate(state, blocks, host, flags), tree, flags, stale: false };
  };
  const field = StateField.define<BlockState>({
    create: (state) => compute(state, null),
    update(value, tr) {
      const tree = syntaxTree(tr.state);
      const flags = tr.state.field(livePreviewFlags, false);
      const changed = tr.docChanged || !!tr.selection || tree != value.tree || flags != value.flags || value.stale;
      if (!changed) return value;
      if (flags?.frozen || isComposing(tr)) {
        return { ...value, decorations: tr.docChanged ? value.decorations.map(tr.changes) : value.decorations, stale: true };
      }
      // Selection-only changes inside one block state do not need new decoration objects, but the
      // touched set is cheap to recompute from the cached block list.
      return compute(tr.state, tr.docChanged ? null : value);
    },
    provide: (f) => EditorView.decorations.from(f, (value) => value.decorations),
  });
  return field;
}
