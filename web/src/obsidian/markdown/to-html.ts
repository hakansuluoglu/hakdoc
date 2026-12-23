// Tree → HTML strings, one per top-level block. DOM-free. The strings are the "section HTML before
// sanitising and post-processing" of design/compat/markdown.md §3 and §8: they are compared with the
// previous parse to decide which sections are re-rendered, and nothing here is trusted: every
// string goes through the sanitiser before it becomes DOM.
import { listFootnotes, type RenderedFootnote } from '@shared/markdown/metadata.ts';
import { defaultCalloutTitle, internalLinkFromUrl, linkDisplayText, parseEmbedDisplay } from '@shared/markdown/links.ts';
import type {
  BlockNode,
  Callout,
  Code,
  Definition,
  FootnoteDefinition,
  InlineFootnote,
  InlineNode,
  List,
  ListItem,
  Loc,
  MarkdownTree,
  Table,
} from '@shared/markdown/types.ts';

export interface SerializeOptions {
  /** A single newline inside a paragraph becomes `<br>` (the `strictLineBreaks: false` default). */
  lineBreaks: boolean;
  /** Emit `data-line` on list items, task checkboxes and code (reading view only). */
  dataLine: boolean;
}

/** One reading-view section before it is rendered. */
export interface SectionHtml {
  /** The block's node type; `text` and `element` are the two synthetic footnote sections. */
  type: string;
  html: string;
  start: Loc;
  end: Loc;
  /** Heading depth for headings, 7 for everything else. */
  level: number;
}

const ESCAPE_TEXT = /[&<]/g;
const ESCAPE_ATTRIBUTE = /["&`]/g;
const ENTITIES: Record<string, string> = { '&': '&#x26;', '<': '&#x3C;', '"': '&#x22;', '`': '&#x60;' };

function text(value: string): string {
  return value.replace(ESCAPE_TEXT, (char) => ENTITIES[char]!);
}

function attr(name: string, value: string | number): string {
  return ` ${name}="${String(value).replace(ESCAPE_ATTRIBUTE, (char) => ENTITIES[char]!)}"`;
}

// First character of a highlight → `data-highlight` colour (markdown.md §2.9).
const HIGHLIGHT_COLOURS: Record<string, string> = {
  '🔴': 'red',
  '🟥': 'red',
  '🟠': 'orange',
  '🟧': 'orange',
  '🟡': 'yellow',
  '🟨': 'yellow',
  '🟢': 'green',
  '🟩': 'green',
  '🔵': 'blue',
  '🟦': 'blue',
  '🟣': 'purple',
  '🟪': 'purple',
};

/** Percent-encodes what cannot stand in a URL as written; existing escapes are kept. */
function normalizeUri(url: string): string {
  return url.replace(/%(?![0-9A-Fa-f]{2})|[^\w\-.~!$&'()*+,;=:/?#@%]+/gu, (part) => {
    try {
      return encodeURIComponent(part);
    } catch {
      // A lone surrogate cannot be encoded.
      return '%EF%BF%BD';
    }
  });
}

function plainText(children: InlineNode[]): string {
  let out = '';
  for (const node of children) {
    if (node.type === 'html' || node.type === 'blockId' || node.type === 'inlineComment') continue;
    if ('value' in node) out += node.value;
    else if ('children' in node) out += plainText(node.children);
    else if (node.type === 'wikilink' || node.type === 'embed') out += node.displayText;
    else if (node.type === 'tag') out += node.tag;
    else if (node.type === 'image' || node.type === 'imageReference') out += node.alt;
  }
  return out;
}

function isLoose(list: List): boolean {
  return list.spread || list.children.some((item) => item.spread);
}

class Serializer {
  private definitions = new Map<string, Definition>();
  private footnotes: RenderedFootnote[];
  private footnoteByNode = new Map<object, RenderedFootnote>();
  private footnoteById = new Map<string, RenderedFootnote>();
  /** How often each footnote has been referenced so far, by index. */
  private referencesSeen: number[] = [];
  /** First line of the section being serialised; `data-line` is relative to it. */
  private sectionLine = 0;

  constructor(
    private tree: MarkdownTree,
    private source: string,
    private options: SerializeOptions,
  ) {
    for (const node of tree.children) {
      // The first definition of a label wins (CommonMark).
      if (node.type === 'definition' && !this.definitions.has(node.identifier)) this.definitions.set(node.identifier, node);
    }
    this.footnotes = listFootnotes(tree);
    for (const footnote of this.footnotes) {
      this.footnoteByNode.set(footnote.node, footnote);
      if (footnote.node.type === 'footnoteDefinition') this.footnoteById.set(footnote.id, footnote);
      this.referencesSeen.push(0);
    }
  }

  sections(): SectionHtml[] {
    const out: SectionHtml[] = [];
    for (const node of this.tree.children) {
      this.sectionLine = node.position.start.line;
      out.push({
        type: node.type,
        html: this.guarded(node),
        start: node.position.start,
        end: node.position.end,
        level: node.type === 'heading' ? node.depth : 7,
      });
    }
    if (this.footnotes.length > 0) {
      // Where the reference puts its two synthetic sections: behind the last non-blank line.
      const trimmed = this.source.replace(/[\r\n]+$/, '');
      let line = 1;
      for (let index = 0; index < trimmed.length; index++) {
        const code = trimmed.charCodeAt(index);
        if (code === 10 || (code === 13 && trimmed.charCodeAt(index + 1) !== 10)) line++;
      }
      const loc: Loc = { line, col: 0, offset: trimmed.length };
      this.sectionLine = line;
      out.push({ type: 'text', html: '\n', start: loc, end: loc, level: 7 });
      out.push({ type: 'element', html: this.footnoteSection(), start: loc, end: loc, level: 7 });
    }
    return out;
  }

  /** Nesting depth is unbounded in the input; a block too deep for the call stack degrades to its source text. */
  private guarded(node: BlockNode): string {
    try {
      return this.block(node);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return `<p>${text(this.source.slice(node.position.start.offset, node.position.end.offset))}</p>`;
    }
  }

  private line(node: { position: { start: Loc } }): string {
    return this.options.dataLine ? attr('data-line', node.position.start.line - this.sectionLine) : '';
  }

  private block(node: BlockNode): string {
    switch (node.type) {
      case 'paragraph':
        return `<p>${this.inlines(node.children)}</p>`;
      case 'heading': {
        const first = node.children[0];
        const last = node.children[node.children.length - 1];
        const raw = first && last ? this.source.slice(first.position.start.offset, last.position.end.offset).trim() : '';
        return `<h${node.depth}${attr('data-heading', raw)}>${this.inlines(node.children)}</h${node.depth}>`;
      }
      case 'list':
        return this.list(node);
      case 'listItem':
        return this.listItem(node, false);
      case 'blockquote':
        return `<blockquote>\n${this.blocks(node.children, '\n')}${node.children.length > 0 ? '\n' : ''}</blockquote>`;
      case 'callout':
        return this.callout(node);
      case 'code':
        return this.code(node);
      case 'table':
        return this.table(node);
      case 'html':
        return node.value;
      case 'thematicBreak':
        return '<hr>';
      case 'math':
        return `<div class="math math-block">${text(node.value)}</div>`;
      case 'yaml':
        return `<pre class="frontmatter"><code class="language-yaml">${text(node.value)}</code></pre>`;
      case 'comment':
      case 'footnoteDefinition':
      case 'definition':
        return '';
      default:
        return '';
    }
  }

  private blocks(children: BlockNode[], separator: string): string {
    let out = '';
    let first = true;
    for (const child of children) {
      const html = this.block(child);
      // Definitions, comments and footnote definitions render as nothing, wherever they sit.
      if (html === '' && (child.type === 'definition' || child.type === 'comment' || child.type === 'footnoteDefinition')) continue;
      if (!first) out += separator;
      out += html;
      first = false;
    }
    return out;
  }

  private list(node: List): string {
    const loose = isLoose(node);
    const hasTask = node.children.some((item) => item.checked !== null && item.checked !== undefined);
    let open = node.ordered ? '<ol' : '<ul';
    if (hasTask) open += ' class="contains-task-list"';
    if (node.ordered && typeof node.start === 'number' && node.start !== 1) open += attr('start', node.start);
    let out = `${open}>\n`;
    for (const item of node.children) out += `${this.listItem(item, loose)}\n`;
    return `${out}${node.ordered ? '</ol>' : '</ul>'}`;
  }

  private listItem(node: ListItem, loose: boolean): string {
    const isTask = node.checked !== null && node.checked !== undefined;
    const status = node.task ?? (node.checked ? 'x' : ' ');
    let open = '<li';
    let checkbox = '';
    if (isTask) {
      open += ` class="task-list-item${status === ' ' ? '' : ' is-checked'}"${attr('data-task', status)}`;
      checkbox = `<input class="task-list-item-checkbox" type="checkbox"${status === ' ' ? '' : ' checked'}${this.line(node)}>`;
    }
    open += `${this.line(node)}>`;

    let body = '';
    let placedCheckbox = !isTask;
    const children = node.children.filter((child) => child.type !== 'definition' && child.type !== 'comment' && child.type !== 'footnoteDefinition');
    children.forEach((child, index) => {
      const isParagraph = child.type === 'paragraph';
      // A line ending before every child, except a first paragraph of a tight item.
      if (loose || index !== 0 || !isParagraph) body += '\n';
      if (isParagraph) {
        const content = (placedCheckbox ? '' : checkbox) + this.inlines(child.children);
        if (index === 0) placedCheckbox = true;
        body += loose ? `<p>${content}</p>` : content;
      } else {
        body += this.block(child);
      }
    });
    const tail = children[children.length - 1];
    if (tail && (loose || tail.type !== 'paragraph')) body += '\n';
    // A task whose item does not start with a paragraph still gets its checkbox, first in the item.
    if (!placedCheckbox) body = checkbox + body;
    return `${open}${body}</li>`;
  }

  private callout(node: Callout): string {
    const title = node.title.length > 0 ? this.inlines(node.title) : text(defaultCalloutTitle(node.calloutType));
    let out =
      `<div class="callout"${attr('data-callout', node.calloutType)}${attr('data-callout-fold', node.fold)}${attr('data-callout-metadata', node.metadata)}>` +
      `<div class="callout-title"><div class="callout-icon"></div><div class="callout-title-inner">${title}</div></div>`;
    if (node.children.length > 0) out += `<div class="callout-content">\n${this.blocks(node.children, '\n')}\n</div>`;
    return `${out}</div>`;
  }

  private code(node: Code): string {
    const lang = node.lang ? node.lang.toLowerCase() : '';
    const cls = lang ? attr('class', `language-${lang}`) : '';
    return `<pre><code${cls}${this.line(node)}>${node.value ? `${text(node.value)}\n` : ''}</code></pre>`;
  }

  private table(node: Table): string {
    const [head, ...body] = node.children;
    if (!head) return '<table>\n</table>';
    const columns = node.align.length > 0 ? node.align.length : head.children.length;
    const row = (cells: Table['children'][number], tag: 'th' | 'td'): string => {
      let out = '<tr>\n';
      // Short rows are padded with empty cells, long rows cut to the header's width.
      for (let index = 0; index < columns; index++) {
        const cell = cells.children[index];
        const align = node.align[index];
        out += `<${tag}${align ? attr('align', align) : ''}>${cell ? this.inlines(cell.children) : ''}</${tag}>\n`;
      }
      return `${out}</tr>`;
    };
    let out = `<table>\n<thead>\n${row(head, 'th')}\n</thead>`;
    if (body.length > 0) out += `\n<tbody>\n${body.map((cells) => row(cells, 'td')).join('\n')}\n</tbody>`;
    return `${out}\n</table>`;
  }

  private inlines(children: InlineNode[]): string {
    let out = '';
    for (const child of children) out += this.inline(child);
    return out;
  }

  private inline(node: InlineNode): string {
    switch (node.type) {
      case 'text':
        if (node.value === '\n') return this.options.lineBreaks ? '<br>\n' : '\n';
        return text(node.value);
      case 'break':
        return '<br>\n';
      case 'emphasis':
        return `<em>${this.inlines(node.children)}</em>`;
      case 'strong':
        return `<strong>${this.inlines(node.children)}</strong>`;
      case 'delete':
        return `<del>${this.inlines(node.children)}</del>`;
      case 'highlight':
        return this.highlight(node.children);
      case 'inlineCode':
        return `<code>${text(node.value)}</code>`;
      case 'inlineMath':
        return `<span class="math ${node.display ? 'math-block' : 'math-inline'}">${text(node.value)}</span>`;
      case 'html':
        return node.value;
      case 'wikilink': {
        const label = linkDisplayText(node.link);
        // The tooltip repeats the target only when the visible text hides it.
        const tooltip = node.displayText !== label ? `${attr('aria-label', label)}${attr('data-tooltip-position', 'top')}` : '';
        return `<a class="internal-link"${attr('href', node.link)}${attr('data-href', node.link)}${tooltip}>${text(node.displayText)}</a>`;
      }
      case 'embed': {
        // Without a caption the alt text is the target in its display form.
        const alt = node.alt === node.link ? linkDisplayText(node.link) : node.alt;
        let out = `<span class="internal-embed"${attr('src', node.link)}${attr('alt', alt)}`;
        if (node.width !== undefined) out += attr('width', node.width);
        if (node.height !== undefined) out += attr('height', node.height);
        return `${out}>${text(node.displayText)}</span>`;
      }
      case 'link':
        return this.link(node.url, node.title, node.children, true);
      case 'linkReference': {
        const definition = this.definitions.get(node.identifier);
        if (!definition) return text(this.source.slice(node.position.start.offset, node.position.end.offset));
        // Reference links are external anchors with the raw URL, even for vault files (§2.2).
        return this.link(definition.url, definition.title, node.children, false);
      }
      case 'image':
        return this.image(node.url, node.alt, node.title, true);
      case 'imageReference': {
        const definition = this.definitions.get(node.identifier);
        if (!definition) return text(this.source.slice(node.position.start.offset, node.position.end.offset));
        return this.image(definition.url, node.alt, definition.title, false);
      }
      case 'tag':
        return `<a class="tag"${attr('href', node.tag)}>${text(node.tag)}</a>`;
      case 'footnoteReference': {
        const footnote = this.footnoteById.get(node.identifier);
        // A reference without a definition renders as the bare id.
        if (!footnote) return text(node.label);
        return this.footnoteReference(footnote, node.label);
      }
      case 'inlineFootnote': {
        const footnote = this.footnoteByNode.get(node);
        if (!footnote) return '';
        return this.footnoteReference(footnote, footnote.id);
      }
      case 'inlineComment':
      case 'blockId':
        return '';
      default:
        return '';
    }
  }

  private highlight(children: InlineNode[]): string {
    let colour = '';
    let content = children;
    const first = children[0];
    if (first && first.type === 'text') {
      const head = String.fromCodePoint(first.value.codePointAt(0) ?? 0);
      const found = HIGHLIGHT_COLOURS[head];
      if (found) {
        colour = found;
        content = [{ ...first, value: first.value.slice(head.length) }, ...children.slice(1)];
      }
    }
    return `<mark${attr('data-highlight', colour)}>${this.inlines(content)}</mark>`;
  }

  private link(url: string, title: string | null, children: InlineNode[], mayBeInternal: boolean): string {
    const internal = mayBeInternal ? internalLinkFromUrl(url) : null;
    const content = this.inlines(children);
    if (internal !== null) {
      return `<a${attr('href', internal)}${attr('data-href', internal)} class="internal-link"${title ? attr('title', title) : ''}>${content}</a>`;
    }
    url = normalizeUri(url);
    const tooltip = plainText(children) !== url ? `${attr('aria-label', url)}${attr('data-tooltip-position', 'top')}` : '';
    return `<a${attr('href', url)}${title ? attr('title', title) : ''} class="external-link" target="_blank" rel="noopener nofollow"${tooltip}>${content}</a>`;
  }

  private image(url: string, alt: string, title: string | null, mayBeInternal: boolean): string {
    const display = parseEmbedDisplay(alt, alt);
    const size = `${display.width !== undefined ? attr('width', display.width) : ''}${display.height !== undefined ? attr('height', display.height) : ''}`;
    const internal = mayBeInternal ? internalLinkFromUrl(url) : null;
    if (internal !== null) return `<span class="internal-embed"${attr('src', internal)}${attr('alt', display.alt)}${size}></span>`;
    return `<img${attr('src', normalizeUri(url))}${attr('alt', display.alt)}${size}${title ? attr('title', title) : ''}>`;
  }

  private footnoteReference(footnote: RenderedFootnote, footref: string): string {
    const number = footnote.index + 1;
    const seen = this.referencesSeen[footnote.index] ?? 0;
    this.referencesSeen[footnote.index] = seen + 1;
    // The first reference is "1", later ones "1-1", "1-2", …
    const label = seen === 0 ? String(number) : `${number}-${seen}`;
    return (
      `<sup class="footnote-ref"${attr('data-footnote-id', `fnref-${label}`)}>` +
      `<a class="footnote-link"${attr('href', `#fn-${number}`)}${attr('data-footref', footref)}>[${label}]</a></sup>`
    );
  }

  private footnoteSection(): string {
    let out = '<section class="footnotes"><hr><ol>\n';
    for (const footnote of this.footnotes) {
      const number = footnote.index + 1;
      let backrefs = '';
      for (let index = 0; index < footnote.references; index++) {
        const label = index === 0 ? String(number) : `${number}-${index}`;
        backrefs += `<a class="footnote-backref footnote-link"${attr('href', `#fnref-${label}`)}>↩︎</a>`;
      }
      // The reference emits the definition's line relative to this section here, which is negative.
      out += `<li${attr('data-footnote-id', `fn-${number}`)}${this.line(footnote.node)}>`;
      if (footnote.node.type === 'footnoteDefinition') {
        const children = (footnote.node as FootnoteDefinition).children;
        const last = children[children.length - 1];
        children.forEach((child) => {
          if (child === last && child.type === 'paragraph') out += `<p>${this.inlines(child.children)}${backrefs}</p>`;
          else out += this.block(child);
        });
        if (!last || last.type !== 'paragraph') out += backrefs;
      } else {
        out += this.inlines((footnote.node as InlineFootnote).children) + backrefs;
      }
      out += '</li>\n';
    }
    return `${out}</ol></section>`;
  }
}

/** One entry per top-level block, plus the two synthetic footnote sections when a footnote renders. */
export function serializeSections(tree: MarkdownTree, source: string, options: SerializeOptions): SectionHtml[] {
  return new Serializer(tree, source, options).sections();
}
