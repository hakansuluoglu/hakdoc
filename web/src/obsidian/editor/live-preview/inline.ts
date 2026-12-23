// Inline Live Preview (design/compat/editor.md §7.2): hides syntax that is not "touched", wraps link
// text, bullets and quote markers, and replaces tasks, images, inline math and inline HTML with
// widgets. Built from the token classes of the syntax tree, over the visible ranges only.
import { syntaxTree } from '@codemirror/language';
import { type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { lineClassNodeProp, tokenClassNodeProp } from '../cm/stream-language';
import { livePreviewState } from '../state-fields';
import { isTouched, livePreviewFlags } from './state';
import {
  CheckboxWidget,
  EmbedWidget,
  ExternalLinkWidget,
  FlairWidget,
  HiddenWidget,
  HrWidget,
  HtmlWidget,
  ImageWidget,
  MathWidget,
  QuoteBorderWidget,
  codeBlockProcessor,
  isExternalUrl,
  isImagePath,
  parseImageSize,
  type LivePreviewHost,
} from './widgets';

interface Token {
  from: number;
  to: number;
  /** Class names of the token. */
  has: ReadonlySet<string>;
}

const classSets = new Map<string, ReadonlySet<string>>();
function classSet(classes: string): ReadonlySet<string> {
  let set = classSets.get(classes);
  if (!set) classSets.set(classes, (set = new Set(classes.split(' '))));
  return set;
}

const hidden = Decoration.replace({ widget: new HiddenWidget() });
const quoteBorder = Decoration.replace({ widget: new QuoteBorderWidget() });
const hr = Decoration.replace({ widget: new HrWidget() });
const transparent = Decoration.mark({ class: 'cm-transparent' });
const underline = Decoration.mark({ class: 'cm-underline', attributes: { tabindex: '-1', draggable: 'true' } });
const unresolved = Decoration.mark({ class: 'is-unresolved' });
const listBullet = Decoration.mark({ class: 'list-bullet' });
const listNumber = Decoration.mark({ class: 'list-number' });
const hrLine = Decoration.line({ class: 'hr' });
const taskLines = new Map<string, Decoration>();

function taskLine(status: string): Decoration {
  let deco = taskLines.get(status);
  if (!deco) taskLines.set(status, (deco = Decoration.line({ attributes: { 'data-task': status } })));
  return deco;
}

const EMPHASIS_OPEN = ['formatting-strong', 'formatting-em', 'formatting-strikethrough', 'formatting-highlight', 'formatting-code'];
const EMPHASIS_END = ['formatting-strong-end', 'formatting-em-end', 'formatting-strikethrough-end', 'formatting-highlight-end', 'formatting-code-end'];

/** Extent of the fenced code block that contains a fence line, by scanning for its other fence. */
function codeBlockRange(doc: Text, lineNo: number, begin: boolean): { from: number; to: number; language: string } {
  const here = doc.line(lineNo);
  if (begin) {
    const m = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(here.text);
    const fence = m ? m[1]! : '```';
    const close = new RegExp(`^\\s*${fence[0] == '`' ? '`' : '~'}{${fence.length},}\\s*$`);
    let to = doc.length;
    for (let n = lineNo + 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (close.test(line.text)) {
        to = line.to;
        break;
      }
    }
    return { from: here.from, to, language: m ? m[2]! : '' };
  }
  const fence = /^\s*(`{3,}|~{3,})/.exec(here.text)?.[1] ?? '```';
  const open = new RegExp(`^\\s*${fence[0] == '`' ? '`' : '~'}{${fence.length},}`);
  let from = here.from;
  for (let n = lineNo - 1; n >= 1; n--) {
    const line = doc.line(n);
    if (open.test(line.text)) {
      from = line.from;
      break;
    }
  }
  return { from, to: here.to, language: '' };
}

class InlineBuilder {
  readonly out: Range<Decoration>[] = [];
  private readonly state: EditorState;
  private readonly doc: Text;
  private readonly resolved = new Map<string, boolean>();
  private readonly generation: number;

  constructor(
    private readonly view: EditorView,
    private readonly host: LivePreviewHost,
  ) {
    this.state = view.state;
    this.doc = view.state.doc;
    this.generation = view.state.field(livePreviewFlags, false)?.generation ?? 0;
  }

  private touched(from: number, to: number): boolean {
    return isTouched(this.state, from, to);
  }

  private text(from: number, to: number): string {
    return this.doc.sliceString(from, to);
  }

  private hide(from: number, to: number): void {
    if (to > from) this.out.push(hidden.range(from, to));
  }

  private isResolved(linktext: string): boolean {
    let known = this.resolved.get(linktext);
    if (known === undefined) {
      const path = linktext.split('#')[0]!.split('|')[0]!;
      let file: unknown = null;
      try {
        file = path ? this.host.app.metadataCache?.getFirstLinkpathDest?.(path, this.host.path) : this.host.file;
      } catch {
        file = null;
      }
      known = !!file || path == '';
      this.resolved.set(linktext, known);
    }
    return known;
  }

  /** Decorations of one line from its line classes and tokens. */
  line(lineFrom: number, lineTo: number, lineClasses: string, tokens: Token[]): void {
    const lineTouched = this.touched(lineFrom, lineTo);
    const classes = lineClasses ? classSet(lineClasses) : null;

    if (classes?.has('HyperMD-codeblock')) {
      this.fence(lineFrom, lineTo, classes);
      return;
    }
    if (classes?.has('HyperMD-hr')) {
      if (!lineTouched && lineTo > lineFrom) {
        this.out.push(hrLine.range(lineFrom), hr.range(lineFrom, lineTo));
      }
      return;
    }

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      const { has } = token;

      // Heading marker: hidden unless the heading is only the marker; the whole line reveals it.
      if (i == 0 && has.has('formatting-header') && classes?.has('HyperMD-header')) {
        if (!lineTouched && token.to < lineTo && /^\s*#{1,6}\s/.test(this.text(lineFrom, token.to))) this.hide(token.from, token.to);
        continue;
      }
      if (has.has('formatting-escape')) {
        if (!lineTouched) this.hide(token.from, token.to);
        continue;
      }
      if (has.has('formatting-quote')) {
        if (!lineTouched && !has.has('hmd-callout')) {
          if (has.has('formatting-quote-1')) this.out.push(transparent.range(token.from, token.to));
          else {
            // The marker character only; the space after it stays.
            const marker = this.text(token.from, token.to);
            const end = token.from + (marker.indexOf('>') + 1 || marker.length);
            this.out.push(quoteBorder.range(token.from, end));
          }
        }
        continue;
      }
      if (has.has('formatting-list')) {
        const next = tokens[i + 1];
        const marker = this.text(token.from, token.to);
        const markerEnd = token.from + marker.trimEnd().length;
        if (next && next.has.has('formatting-task') && next.from == token.to) {
          const status = this.text(next.from + 1, next.from + 2);
          this.out.push(taskLine(status).range(lineFrom));
          // Revealed only by a caret between the line start and the closing bracket.
          if (!this.touched(lineFrom, next.to)) {
            this.out.push(Decoration.replace({ widget: new CheckboxWidget(status) }).range(token.from, next.to));
          }
          i++;
        } else if (has.has('formatting-list-ul')) {
          this.out.push(listBullet.range(token.from, markerEnd));
        } else {
          this.out.push(listNumber.range(token.from, markerEnd));
        }
        continue;
      }

      // Runs of emphasis-like markers: everything from the outermost opening marker to its close.
      if (has.has('formatting') && EMPHASIS_OPEN.some((name) => has.has(name)) && !EMPHASIS_END.some((name) => has.has(name))) {
        i = this.emphasisRun(tokens, i, lineTo);
        continue;
      }

      if (has.has('formatting-math-begin') && !has.has('math-block')) {
        i = this.inlineMath(tokens, i);
        continue;
      }
      if (has.has('hmd-html-begin')) {
        i = this.inlineHtml(tokens, i, lineFrom, lineTo);
        continue;
      }
      if (has.has('formatting-link-start') && !has.has('footref')) {
        i = this.wikilink(tokens, i, lineFrom, lineTo);
        continue;
      }
      if (has.has('image-marker')) {
        i = this.image(tokens, i);
        continue;
      }
      if (has.has('formatting-link') && has.has('link') && !has.has('image') && !has.has('hmd-barelink') && !has.has('hmd-barelink2')) {
        i = this.markdownLink(tokens, i);
        continue;
      }
      if (has.has('url') && !has.has('string') && !has.has('link') && !has.has('formatting') && !has.has('hmd-footnote-url')) {
        // A bare URL or e-mail address.
        this.out.push(underline.range(token.from, token.to));
        continue;
      }
    }
  }

  /** Fence lines of a code block: hidden unless the block is touched; the opening line carries the flair. */
  private fence(lineFrom: number, lineTo: number, classes: ReadonlySet<string>): void {
    const begin = classes.has('HyperMD-codeblock-begin'), end = classes.has('HyperMD-codeblock-end');
    if (!begin && !end) return;
    const lineNo = this.doc.lineAt(lineFrom).number;
    const block = codeBlockRange(this.doc, lineNo, begin);
    if (this.touched(block.from, block.to)) return;
    if (begin) {
      // A block with a registered processor is replaced as a whole by the block layer.
      this.hide(lineFrom, lineTo);
      this.out.push(Decoration.widget({ widget: new FlairWidget(block.language), side: 1 }).range(lineTo));
    } else {
      this.hide(lineFrom, lineTo);
    }
  }

  private emphasisRun(tokens: Token[], start: number, lineTo: number): number {
    let depth = 0, end = start;
    const markers: Token[] = [];
    for (let i = start; i < tokens.length; i++) {
      const { has } = tokens[i]!;
      if (has.has('formatting')) {
        const opens = EMPHASIS_OPEN.filter((name) => has.has(name)).length;
        const closes = EMPHASIS_END.filter((name) => has.has(name)).length;
        if (opens) {
          markers.push(tokens[i]!);
          // A closing marker carries both its `formatting-x` and its `formatting-x-end` class.
          depth += opens - 2 * closes;
        }
      }
      end = i;
      if (depth <= 0) break;
      // A gap of unstyled text between tokens cannot happen inside a run; a run that does not close
      // on this line extends to the line end.
    }
    const from = tokens[start]!.from;
    const to = depth > 0 ? lineTo : tokens[end]!.to;
    const revealed = this.touched(from, to);
    // Constructs nested inside the run (links, math …) are processed with the run's reveal state.
    for (let i = start; i <= end; i++) {
      const token = tokens[i]!;
      const { has } = token;
      if (markers.includes(token)) {
        if (!revealed) this.hide(token.from, token.to);
        continue;
      }
      if (has.has('formatting-link-start') && !has.has('footref')) {
        i = this.wikilink(tokens, i, from, to, revealed);
      } else if (has.has('image-marker')) {
        i = this.image(tokens, i);
      } else if (has.has('formatting-link') && has.has('link') && !has.has('image') && !has.has('hmd-barelink') && !has.has('hmd-barelink2')) {
        i = this.markdownLink(tokens, i, revealed);
      } else if (has.has('formatting-math-begin') && !has.has('math-block')) {
        i = this.inlineMath(tokens, i, revealed);
      } else if (has.has('formatting-escape')) {
        if (!revealed) this.hide(token.from, token.to);
      } else if (has.has('url') && !has.has('string') && !has.has('link') && !has.has('formatting')) {
        this.out.push(underline.range(token.from, token.to));
      }
      if (i > end) end = i;
    }
    return end;
  }

  private inlineMath(tokens: Token[], start: number, forceReveal = false): number {
    let end = start;
    while (end < tokens.length - 1 && !tokens[end]!.has.has('formatting-math-end')) end++;
    if (!tokens[end]!.has.has('formatting-math-end')) return end;
    const from = tokens[start]!.from, to = tokens[end]!.to;
    if (forceReveal || this.touched(from, to)) return end;
    const source = this.text(tokens[start]!.to, tokens[end]!.from);
    this.out.push(Decoration.replace({ widget: new MathWidget(source, false) }).range(from, to));
    return end;
  }

  private inlineHtml(tokens: Token[], start: number, lineFrom: number, lineTo: number): number {
    let end = start;
    while (end < tokens.length - 1 && !tokens[end]!.has.has('hmd-html-end')) end++;
    const closed = tokens[end]!.has.has('hmd-html-end');
    const from = tokens[start]!.from;
    // A run that starts its line and does not close on it is an HTML block (the block layer's).
    if (!closed) return end;
    const to = tokens[end]!.to;
    if (from == lineFrom && to == lineTo) return end; // a whole-line block
    if (this.touched(from, to)) return end;
    this.out.push(Decoration.replace({ widget: new HtmlWidget(this.text(from, to), false) }).range(from, to));
    return end;
  }

  private wikilink(tokens: Token[], start: number, scopeFrom: number, scopeTo: number, forceReveal = false): number {
    let end = start;
    while (end < tokens.length - 1 && !tokens[end]!.has.has('formatting-link-end')) end++;
    if (!tokens[end]!.has.has('formatting-link-end')) return end;
    const embed = tokens[start]!.has.has('formatting-embed');
    const from = tokens[start]!.from, to = tokens[end]!.to;
    let target = '', alias = '';
    let targetFrom = -1, targetTo = -1, aliasFrom = -1, aliasTo = -1;
    for (let i = start + 1; i < end; i++) {
      const token = tokens[i]!;
      if (token.has.has('link-alias-pipe')) continue;
      if (token.has.has('link-alias')) {
        alias += this.text(token.from, token.to);
        if (aliasFrom < 0) aliasFrom = token.from;
        aliasTo = token.to;
      } else if (token.has.has('hmd-internal-link')) {
        target += this.text(token.from, token.to);
        if (targetFrom < 0) targetFrom = token.from;
        targetTo = token.to;
      }
    }
    if (targetFrom < 0) return end;
    const revealed = forceReveal || this.touched(from, to);

    if (embed) {
      const path = target.split('#')[0]!;
      if (isImagePath(path)) {
        const size = parseImageSize('|' + alias);
        const widget = new ImageWidget(this.host, { src: target, alt: size.width ? path : alias || path, width: size.width, height: size.height }, true);
        // Touched: the source stays and the image follows it.
        if (revealed) this.out.push(Decoration.widget({ widget, side: 1 }).range(to));
        else this.out.push(Decoration.replace({ widget }).range(from, to));
        return end;
      }
      // An embed alone on its line is a block widget (the block layer's); here it is inline.
      if (from == scopeFrom && to == scopeTo && this.text(scopeFrom, scopeTo).trim() == this.text(from, to)) return end;
      const widget = new EmbedWidget(this.host, target, alias, this.generation);
      if (revealed) this.out.push(Decoration.widget({ widget, side: 1 }).range(to));
      else this.out.push(Decoration.replace({ widget }).range(from, to));
      return end;
    }

    if (revealed) return end;
    let visibleFrom: number, visibleTo: number;
    if (aliasFrom >= 0) {
      this.hide(from, aliasFrom);
      visibleFrom = aliasFrom;
      visibleTo = aliasTo;
    } else {
      // A link into the same note shows without its leading `#`.
      const skip = target.startsWith('#') && target.length > 1 ? 1 : 0;
      this.hide(from, targetFrom + skip);
      visibleFrom = targetFrom + skip;
      visibleTo = targetTo;
    }
    this.hide(visibleTo, to);
    if (visibleTo > visibleFrom) {
      // `span.is-unresolved` wraps the underlined text: the outer mark goes first.
      if (!this.isResolved(target)) this.out.push(unresolved.range(visibleFrom, visibleTo));
      this.out.push(underline.range(visibleFrom, visibleTo));
    }
    return end;
  }

  /** `[text](url)` and `<url>`. */
  private markdownLink(tokens: Token[], start: number, forceReveal = false): number {
    const open = tokens[start]!;
    const openText = this.text(open.from, open.to);
    if (openText == '<') {
      // Autolink: `<`, url, `>`.
      const url = tokens[start + 1], close = tokens[start + 2];
      if (!url || !close || !close.has.has('formatting-link') || this.text(close.from, close.to) != '>') return start;
      if (!forceReveal && !this.touched(open.from, close.to)) {
        this.hide(open.from, open.to);
        this.hide(close.from, close.to);
      }
      this.out.push(underline.range(url.from, url.to));
      return start + 2;
    }
    if (openText != '[') return start;
    // Find the closing bracket, then the `(` … `)` part.
    let close = start + 1;
    while (close < tokens.length && !(tokens[close]!.has.has('formatting-link') && tokens[close]!.has.has('link') && this.text(tokens[close]!.from, tokens[close]!.to) == ']')) {
      if (!tokens[close]!.has.has('link')) return start;
      close++;
    }
    if (close >= tokens.length) return start;
    const paren = tokens[close + 1];
    if (!paren || !paren.has.has('formatting-link-string') || paren.has.has('hmd-footref2') || this.text(paren.from, paren.to) != '(' || paren.from != tokens[close]!.to) return close;
    let end = close + 2;
    while (end < tokens.length && !(tokens[end]!.has.has('formatting-link-string') && this.text(tokens[end]!.from, tokens[end]!.to) == ')')) {
      if (!tokens[end]!.has.has('url')) return close;
      end++;
    }
    if (end >= tokens.length) return close;
    const from = open.from, to = tokens[end]!.to;
    const href = this.text(paren.to, tokens[end]!.from).trim().replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/, '').replace(/^<(.*)>$/, '$1');
    const external = isExternalUrl(href);
    const textFrom = open.to, textTo = tokens[close]!.from;
    if (!forceReveal && !this.touched(from, to)) {
      this.hide(open.from, open.to);
      this.hide(tokens[close]!.from, to);
      if (textTo > textFrom) {
        if (!external && !this.isResolved(decodeSafe(href))) this.out.push(unresolved.range(textFrom, textTo));
        this.out.push(underline.range(textFrom, textTo));
      }
    }
    // The marker of an external link is always there.
    if (external) this.out.push(Decoration.widget({ widget: new ExternalLinkWidget(href), side: 1 }).range(to));
    return end;
  }

  /** `![alt](url)`: the image replaces the source; touched, the source stays and the image follows. */
  private image(tokens: Token[], start: number): number {
    let end = start + 1;
    // marker, `[`, alt…, `]`, `(`, url, `)`
    while (end < tokens.length && tokens[end]!.has.has('image')) end++;
    const paren = tokens[end];
    if (!paren || !paren.has.has('formatting-link-string') || this.text(paren.from, paren.to) != '(') return start;
    const altFrom = tokens[start + 1] ? tokens[start + 1]!.to : tokens[start]!.to;
    const altTo = tokens[end - 1]!.from;
    let close = end + 1;
    while (close < tokens.length && !(tokens[close]!.has.has('formatting-link-string') && this.text(tokens[close]!.from, tokens[close]!.to) == ')')) {
      if (!tokens[close]!.has.has('url')) return end;
      close++;
    }
    if (close >= tokens.length) return end;
    const from = tokens[start]!.from, to = tokens[close]!.to;
    const href = this.text(paren.to, tokens[close]!.from).trim().replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/, '').replace(/^<(.*)>$/, '$1');
    const size = parseImageSize(altTo > altFrom ? this.text(altFrom, altTo) : '');
    const widget = new ImageWidget(this.host, { src: href, alt: size.alt, width: size.width, height: size.height }, false);
    if (this.touched(from, to)) this.out.push(Decoration.widget({ widget, side: 1 }).range(to));
    else this.out.push(Decoration.replace({ widget }).range(from, to));
    return close;
  }
}

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function build(view: EditorView, host: LivePreviewHost): DecorationSet {
  const { state } = view;
  const { doc } = state;
  const tree = syntaxTree(state);
  const builder = new InlineBuilder(view, host);
  for (const { from, to } of view.visibleRanges) {
    let lineFrom = -1, lineTo = -1, lineClasses = '';
    let tokens: Token[] = [];
    const flush = (): void => {
      if (lineFrom >= 0 && (tokens.length || lineClasses)) builder.line(lineFrom, lineTo, lineClasses, tokens);
      tokens = [];
      lineClasses = '';
    };
    const enterLine = (pos: number): void => {
      const line = doc.lineAt(pos);
      lineFrom = line.from;
      lineTo = line.to;
    };
    tree.iterate({
      from,
      to,
      enter(node) {
        const type = node.type;
        const classes = type.prop(lineClassNodeProp);
        if (classes) {
          flush();
          enterLine(node.from);
          lineClasses = classes;
          return;
        }
        const tokenClasses = type.prop(tokenClassNodeProp);
        if (!tokenClasses) return;
        if (node.from > lineTo || lineFrom < 0) {
          flush();
          enterLine(node.from);
        }
        tokens.push({ from: node.from, to: node.to, has: classSet(tokenClasses) });
        return false;
      },
    });
    flush();
  }
  return Decoration.set(builder.out, true);
}

/** The inline Live Preview plugin of one editor. */
export function inlineLivePreview(host: LivePreviewHost): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      tree: unknown;
      flags: unknown;

      constructor(view: EditorView) {
        this.tree = syntaxTree(view.state);
        this.flags = view.state.field(livePreviewFlags, false);
        this.decorations = build(view, host);
      }

      update(update: ViewUpdate): void {
        const { view, state } = update;
        const tree = syntaxTree(state);
        const flags = state.field(livePreviewFlags, false);
        const changed = update.docChanged || update.viewportChanged || update.selectionSet || tree != this.tree || flags != this.flags;
        if (!changed) return;
        // While the mouse button is down or an input method is composing, decorations must not move
        // under the pointer or the composition: they are only mapped through the changes.
        const mouseDown = (view.plugin(livePreviewState) as { mousedown?: boolean } | null)?.mousedown || flags?.frozen;
        if ((mouseDown || view.composing) && !update.viewportChanged) {
          if (update.docChanged) this.decorations = this.decorations.map(update.changes);
          // Remember that a rebuild is due: `tree`/`flags` stay stale on purpose.
          return;
        }
        this.tree = tree;
        this.flags = flags;
        this.decorations = build(view, host);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

export { codeBlockProcessor, codeBlockRange };
