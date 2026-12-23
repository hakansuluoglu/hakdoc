// Rendered Markdown (dom-and-css §5.2, markdown.md §4) and the properties editor (dom-and-css §5.3).
import { add, collapseIcon, div, el, hide, icon, iconButton, make, span, type Attrs, type Part } from './dom';

// --- properties -------------------------------------------------------------------------------

export type Prop =
  | { key: string; type: 'text'; value: string; link?: boolean }
  | { key: string; type: 'multitext' | 'tags' | 'aliases'; values: string[]; invalid?: number }
  | { key: string; type: 'number'; value: string }
  | { key: string; type: 'checkbox'; value: boolean | null }
  | { key: string; type: 'date'; value: string };

const PROP_ICONS: Record<Prop['type'], string> = {
  text: 'lucide-text',
  multitext: 'lucide-list',
  tags: 'lucide-tags',
  aliases: 'lucide-forward',
  number: 'lucide-binary',
  checkbox: 'lucide-check-square',
  date: 'lucide-calendar',
};

export const SAMPLE_PROPS: Prop[] = [
  { key: 'summary', type: 'text', value: 'Notes on the shared roof garden, güncel durum ve yapılacaklar.' },
  { key: 'related', type: 'text', value: 'Sulama planı', link: true },
  { key: 'authors', type: 'multitext', values: ['Çağla Öztürk', 'Iain Şahin', 'a-very-long-contributor-name-without-spaces'] },
  { key: 'tags', type: 'tags', values: ['bahçe', 'saha/ölçüm', 'review'] },
  { key: 'aliases', type: 'aliases', values: ['Roof garden log', 'Çatı günlüğü'] },
  { key: 'plots', type: 'number', value: '14' },
  { key: 'published', type: 'checkbox', value: true },
  { key: 'archived', type: 'checkbox', value: false },
  { key: 'started', type: 'date', value: '2026-03-21' },
];

export function multiSelect(parent: Node, values: string[], invalid = -1): HTMLDivElement {
  const container = div(parent, 'multi-select-container', undefined, { tabindex: -1 });
  values.forEach((value, index) => {
    const pill = div(container, `multi-select-pill${index === invalid ? ' is-invalid' : ''}`, undefined, { tabindex: 0 });
    div(pill, 'multi-select-pill-content', value);
    icon(div(pill, 'multi-select-pill-remove-button'), 'lucide-x');
  });
  div(container, 'multi-select-input', undefined, { contenteditable: 'true', tabindex: 0 });
  return container;
}

export function metadataContainer(parent: Node, props: Prop[], collapsed = false): HTMLDivElement {
  const container = div(parent, `metadata-container${collapsed ? ' is-collapsed' : ''}`, undefined, { tabindex: -1, 'data-property-count': props.length });
  div(container, 'metadata-error-container');
  const heading = div(container, 'metadata-properties-heading', undefined, { tabindex: 0 });
  collapseIcon(heading, 'div', 'collapse-indicator', collapsed);
  div(heading, 'metadata-properties-title', 'Properties');
  const content = div(container, 'metadata-content');
  const list = div(content, 'metadata-properties');
  for (const prop of props) {
    const row = div(list, 'metadata-property', undefined, { tabindex: 0, 'data-property-key': prop.key });
    const key = div(row, 'metadata-property-key');
    icon(span(key, 'metadata-property-icon', undefined, { 'aria-disabled': 'false' }), PROP_ICONS[prop.type]);
    key.createEl('input', { cls: 'metadata-property-key-input', type: 'text', value: prop.key, attr: { autocapitalize: 'none', enterkeyhint: 'next' } });
    const value = div(row, 'metadata-property-value', undefined, { 'data-property-type': prop.type });
    switch (prop.type) {
      case 'text':
        if (prop.link) {
          const link = div(value, 'metadata-link');
          div(link, 'metadata-link-inner internal-link', prop.value, { 'data-href': prop.value, draggable: 'true' });
          icon(div(link, 'metadata-link-flair'), 'lucide-pencil');
        } else {
          div(value, 'metadata-input-longtext', prop.value, { contenteditable: 'true', placeholder: 'Empty', tabindex: 0, spellcheck: 'false' });
        }
        break;
      case 'multitext':
      case 'tags':
      case 'aliases':
        multiSelect(value, prop.values, prop.invalid);
        break;
      case 'number':
        value.createEl('input', { cls: 'metadata-input metadata-input-number', type: 'number', value: prop.value, attr: { inputmode: 'decimal', step: 'any' } });
        break;
      case 'checkbox': {
        const box = value.createEl('input', { cls: 'metadata-input-checkbox', type: 'checkbox', attr: prop.value === null ? { 'data-indeterminate': 'true' } : { 'data-indeterminate': 'false' } });
        box.checked = prop.value === true;
        box.indeterminate = prop.value === null;
        break;
      }
      case 'date':
        value.createEl('input', { cls: 'metadata-input metadata-input-text mod-date', type: 'date', value: prop.value });
        iconButton(value, 'div', '', 'lucide-link', 'Open link');
        break;
    }
    hide(iconButton(row, 'div', 'metadata-property-warning-icon', 'lucide-alert-triangle', 'Type mismatch'));
  }
  const addButton = div(content, 'metadata-add-button text-icon-button', undefined, { tabindex: 0 });
  icon(span(addButton, 'text-button-icon'), 'lucide-plus');
  span(addButton, 'text-button-label', 'Add property');
  return container;
}

// --- inline content -----------------------------------------------------------------------------

export const strong = (...parts: Part[]): HTMLElement => make('strong', '', parts);
export const em = (...parts: Part[]): HTMLElement => make('em', '', parts);
export const del = (...parts: Part[]): HTMLElement => make('del', '', parts);
export const code = (text: string): HTMLElement => make('code', '', [text]);
export const kbd = (text: string): HTMLElement => make('kbd', '', [text]);
export const sub = (text: string): HTMLElement => make('sub', '', [text]);
export const sup = (text: string): HTMLElement => make('sup', '', [text]);
export const br = (): HTMLElement => make('br');

/** `mark[data-highlight]`: empty value for a plain highlight, a colour name otherwise. */
export const mark = (text: string, colour = ''): HTMLElement => make('mark', '', [text], { 'data-highlight': colour });

export function ilink(target: string, options: { alias?: string; unresolved?: boolean } = {}): HTMLAnchorElement {
  const attr: Attrs = { 'data-href': target, href: target, target: '_blank', rel: 'noopener nofollow' };
  if (options.alias !== undefined) Object.assign(attr, { 'aria-label': target, 'data-tooltip-position': 'top' });
  return make('a', `internal-link${options.unresolved ? ' is-unresolved' : ''}`, [options.alias ?? target], attr);
}

export function xlink(url: string, text?: string): HTMLAnchorElement {
  const attr: Attrs = { href: url, rel: 'noopener nofollow', target: '_blank' };
  if (text !== undefined && text !== url) Object.assign(attr, { 'aria-label': url, 'data-tooltip-position': 'top' });
  return make('a', 'external-link', [text ?? url], attr);
}

export const tag = (name: string): HTMLAnchorElement => make('a', 'tag', [`#${name}`], { href: `#${name}`, target: '_blank', rel: 'noopener nofollow' });

const DOC_ID = '5f0c2a9be41d7a63';

export function fnref(n: number, id: string): HTMLElement {
  const ref = make('sup', 'footnote-ref', [], { 'data-footnote-id': `fnref-${n}-${DOC_ID}`, id: `fnref-${n}-${DOC_ID}` });
  el(ref, 'a', 'footnote-link', `[${n}]`, { href: `#fn-${n}-${DOC_ID}`, 'data-footref': id });
  return ref;
}

/** Math placeholders: the typeset output is a lazy library, so the box holds its source text. */
export const mathInline = (tex: string): HTMLElement => make('span', 'math math-inline is-loaded', [tex]);

const SVG_IMAGE = (width: number, height: number, label: string, fill: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${fill}"/><circle cx="${width * 0.3}" cy="${height * 0.4}" r="${height * 0.18}" fill="#f4d35e"/><path d="M0 ${height} L${width * 0.35} ${height * 0.55} L${width * 0.6} ${height * 0.8} L${width * 0.8} ${height * 0.6} L${width} ${height} Z" fill="#2a6f4e"/><text x="12" y="24" font-family="sans-serif" font-size="14" fill="#fff">${label}</text></svg>`,
  )}`;

export const imageUrl = (width = 480, height = 240, label = 'image'): string => SVG_IMAGE(width, height, label, '#3a6ea5');

/** A silent 44-byte WAV, so media elements have a source that never reaches the network. */
export const AUDIO_URL = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

export function imageEmbed(tagName: 'span' | 'div', src: string, options: { width?: number; alt?: string; extra?: string } = {}): HTMLElement {
  const alt = options.alt ?? src;
  const size: Attrs = options.width === undefined ? {} : { width: options.width };
  const host = make(tagName, `internal-embed media-embed image-embed is-loaded${options.extra ? ` ${options.extra}` : ''}`, [], { src, alt, ...size });
  // The editor widget wraps the image (editor.md §7.2); the reading view holds it directly.
  const holder = tagName === 'div' ? div(host, 'image-wrapper') : host;
  el(holder, 'img', '', undefined, { alt, ...size, src: imageUrl(480, 240, alt) });
  if (tagName === 'div') div(holder, 'image-resize-corner');
  return host;
}

// --- block content ------------------------------------------------------------------------------

export interface Item {
  parts: Part[];
  task?: string;
  collapsed?: boolean;
  children?: ListSpec;
  dir?: string;
}

export interface ListSpec {
  ordered?: boolean;
  start?: number;
  loose?: boolean;
  items: Item[];
}

export interface CalloutSpec {
  type: string;
  icon: string;
  title: Part[];
  fold?: '' | '+' | '-';
  metadata?: string;
  body?: (content: HTMLElement, md: Rendered) => void;
}

export type Token = string | [type: string, text: string];

/** `[data-callout]` value to icon id, one entry per row of the table in dom-and-css §5.2. */
export const CALLOUT_ICONS: Array<[types: string[], iconId: string]> = [
  [['note'], 'lucide-pencil'],
  [['abstract', 'summary', 'tldr'], 'lucide-clipboard-list'],
  [['info'], 'lucide-info'],
  [['todo'], 'lucide-check-circle-2'],
  [['important'], 'lucide-flame'],
  [['tip', 'hint'], 'lucide-flame'],
  [['success', 'check', 'done'], 'lucide-check'],
  [['question', 'help', 'faq'], 'help-circle'],
  [['warning', 'caution', 'attention'], 'lucide-alert-triangle'],
  [['failure', 'fail', 'missing'], 'lucide-x'],
  [['danger', 'error'], 'lucide-zap'],
  [['bug'], 'lucide-bug'],
  [['example'], 'lucide-list'],
  [['quote', 'cite'], 'quote-glyph'],
];

/**
 * Writes rendered blocks into `host`. With `wrap` each top-level block gets its reading-view
 * `div.el-<tag>` wrapper and the reading-only decorations (bullets, collapse indicators); without
 * it the output has the shape of `MarkdownRenderer.render()`.
 */
export class Rendered {
  private line = 0;

  constructor(readonly host: HTMLElement, readonly wrap = true) {}

  /** A block container: the `el-*` wrapper in a reading view, the host itself otherwise. */
  slot(tagName: string, attr?: Attrs): HTMLElement {
    return this.wrap ? div(this.host, `el-${tagName}`, undefined, attr) : this.host;
  }

  heading(level: 1 | 2 | 3 | 4 | 5 | 6, parts: Part[], options: { source?: string; collapsed?: boolean } = {}): HTMLHeadingElement {
    const wrapper = this.slot(`h${level}`);
    if (options.collapsed && this.wrap) wrapper.addClass('is-collapsed');
    const text = parts.map((part) => (typeof part === 'string' ? part : (part.textContent ?? ''))).join('');
    const heading = el(wrapper, `h${level}` as 'h1', '', undefined, { 'data-heading': options.source ?? text, dir: 'auto' });
    if (this.wrap) collapseIcon(heading, 'span', 'heading-collapse-indicator collapse-indicator', options.collapsed);
    add(heading, ...parts);
    return heading;
  }

  p(...parts: Part[]): HTMLParagraphElement {
    return add(el(this.slot('p'), 'p', '', undefined, { dir: 'auto' }), ...parts);
  }

  hr(): void {
    el(this.slot('hr'), 'hr');
  }

  blockquote(fill: (quote: HTMLElement) => void): HTMLElement {
    const quote = el(this.slot('blockquote'), 'blockquote', '', undefined, { dir: 'auto' });
    fill(quote);
    return quote;
  }

  list(spec: ListSpec): HTMLElement {
    this.line = 0;
    return this.listInto(this.slot(spec.ordered ? 'ol' : 'ul'), spec);
  }

  listInto(parent: Node, spec: ListSpec): HTMLElement {
    const hasTasks = spec.items.some((item) => item.task !== undefined);
    const classes = [hasTasks ? 'contains-task-list' : '', !spec.ordered && this.wrap ? 'has-list-bullet' : ''].filter(Boolean).join(' ');
    const list = el(parent, spec.ordered ? 'ol' : 'ul', classes);
    if (spec.ordered && spec.start !== undefined) list.setAttribute('start', String(spec.start));
    for (const item of spec.items) {
      const line = this.line++;
      const isTask = item.task !== undefined;
      const status = item.task === ' ' ? '' : (item.task ?? '');
      const li = el(list, 'li', [isTask ? 'task-list-item' : '', isTask && status !== '' ? 'is-checked' : '', item.collapsed ? 'is-collapsed' : ''].filter(Boolean).join(' '));
      if (isTask) li.setAttribute('data-task', status);
      li.setAttribute('data-line', String(line));
      li.setAttribute('dir', item.dir ?? 'auto');
      if (!spec.ordered && this.wrap) span(li, 'list-bullet');
      if (item.children && this.wrap) collapseIcon(li, 'span', 'list-collapse-indicator collapse-indicator', item.collapsed);
      const textHost = spec.loose ? el(li, 'p') : li;
      if (isTask) {
        const box = textHost.createEl('input', { cls: 'task-list-item-checkbox', type: 'checkbox', attr: { 'data-line': line } });
        if (status !== '') {
          box.checked = true;
          box.setAttribute('checked', '');
        }
      }
      add(textHost, ...item.parts);
      if (item.children) this.listInto(li, item.children);
    }
    return list;
  }

  callout(spec: CalloutSpec, parent?: HTMLElement): HTMLElement {
    const fold = spec.fold ?? '';
    const collapsed = fold === '-';
    const callout = div(parent ?? this.slot('div'), `callout${fold === '' ? '' : ' is-collapsible'}${collapsed ? ' is-collapsed' : ''}`, undefined, {
      'data-callout': spec.type,
      'data-callout-fold': fold,
      'data-callout-metadata': spec.metadata ?? '',
    });
    const title = div(callout, 'callout-title', undefined, { dir: 'auto' });
    icon(div(title, 'callout-icon'), spec.icon);
    add(div(title, 'callout-title-inner'), ...spec.title);
    if (fold !== '') icon(div(title, `callout-fold${collapsed ? ' is-collapsed' : ''}`), 'lucide-chevron-down');
    if (spec.body) {
      const content = div(callout, 'callout-content');
      if (collapsed) hide(content);
      spec.body(content, new Rendered(content, false));
    }
    return callout;
  }

  /** `tokens: null` is a block without a language (`pre > code` with no classes). */
  codeBlock(lang: string | null, tokens: Token[]): HTMLPreElement {
    const pre = el(this.slot('pre'), 'pre', lang === null ? '' : `language-${lang}`);
    const codeEl = el(pre, 'code', lang === null ? '' : `language-${lang} is-loaded`, undefined, { 'data-line': 0 });
    for (const token of tokens) {
      if (typeof token === 'string') add(codeEl, token);
      else el(codeEl, 'span', `token ${token[0]}`, token[1]);
    }
    add(codeEl, '\n');
    icon(el(pre, 'button', 'copy-code-button'), 'lucide-copy');
    return pre;
  }

  table(head: Part[][], rows: Part[][][], aligns: Array<string | null> = []): HTMLTableElement {
    const wrapper = this.slot('table', { dir: 'ltr', style: 'overflow-x: auto;' });
    const table = el(wrapper, 'table');
    const cell = (row: HTMLElement, tagName: 'th' | 'td', parts: Part[], index: number): void => {
      const align = aligns[index];
      add(el(row, tagName, '', undefined, { ...(align ? { align } : {}), dir: 'ltr' }), ...parts);
    };
    const headRow = el(el(table, 'thead'), 'tr');
    head.forEach((parts, index) => cell(headRow, 'th', parts, index));
    const body = el(table, 'tbody');
    for (const row of rows) {
      const tr = el(body, 'tr');
      row.forEach((parts, index) => cell(tr, 'td', parts, index));
    }
    return table;
  }

  mathBlock(tex: string): HTMLElement {
    return div(this.slot('div'), 'math math-block is-loaded', tex);
  }

  mermaid(label: string): HTMLElement {
    return div(this.slot('pre'), 'mermaid', label);
  }

  footnotes(notes: Part[][]): HTMLElement {
    const section = el(this.slot('section'), 'section', 'footnotes');
    el(section, 'hr');
    const list = el(section, 'ol');
    notes.forEach((parts, index) => {
      const n = index + 1;
      const li = el(list, 'li', '', undefined, { 'data-footnote-id': `fn-${n}-${DOC_ID}`, id: `fn-${n}-${DOC_ID}`, dir: 'auto' });
      const p = add(el(li, 'p'), ...parts, ' ');
      el(p, 'a', 'footnote-backref footnote-link', '↩︎', { href: `#fnref-${n}-${DOC_ID}` });
    });
    return section;
  }
}

// --- embeds -------------------------------------------------------------------------------------

/** State classes of a nested preview (embed, hover popover): §7.8, no readable-line-width. */
export const EMBED_CLASSES = 'show-indentation-guide allow-fold-headings allow-fold-lists show-properties';

export interface NoteEmbedOptions {
  title?: string;
  /** Heading embeds: the heading text and level shown in the nested header. */
  heading?: { text: string; level: number };
  /**
   * `view`: a nested reading view with its own sizer, header and `el-*` wrappers (markdown.md §4.6).
   * `render`: the blocks directly in the preview element, the shape of `MarkdownRenderer.render()`.
   */
  shape: 'view' | 'render';
  fill: (md: Rendered) => void;
}

/** Note / heading embed (markdown.md §4.6, editor.md §7.4). `div` is the editor widget form. */
export function noteEmbed(tagName: 'span' | 'div', src: string, options: NoteEmbedOptions): HTMLElement {
  const attr: Attrs = { src, alt: src };
  if (options.heading) attr['data-type'] = 'heading';
  if (tagName === 'div') Object.assign(attr, { tabindex: -1, contenteditable: 'false' });
  const host = make(tagName, 'internal-embed markdown-embed inline-embed is-loaded', [], attr);
  div(host, 'embed-title markdown-embed-title', options.heading ? '' : (options.title ?? src));
  const content = div(host, 'markdown-embed-content node-insert-event');
  if (options.shape === 'view') {
    const view = div(content, `markdown-preview-view markdown-rendered node-insert-event ${EMBED_CLASSES}`);
    const sizer = div(view, 'markdown-preview-sizer markdown-preview-section');
    div(sizer, 'markdown-preview-pusher', undefined, { style: 'width: 1px; height: 0.1px; margin-bottom: 0px;' });
    const header = div(sizer, 'mod-header mod-ui');
    const inlineTitle = div(header, 'inline-title', options.heading?.text ?? options.title ?? src);
    if (options.heading) inlineTitle.setAttribute('data-level', String(options.heading.level));
    options.fill(new Rendered(sizer, true));
    div(div(sizer, 'mod-footer mod-ui'), 'embedded-backlinks');
  } else {
    options.fill(new Rendered(div(content, 'markdown-preview-view markdown-rendered show-indentation-guide'), false));
  }
  hide(div(host, 'markdown-embed-content'));
  icon(div(host, 'markdown-embed-link', undefined, { 'aria-label': 'Open link' }), 'lucide-maximize-2');
  return host;
}

// --- reading view -------------------------------------------------------------------------------

export interface ReadingOptions {
  title: string;
  props?: Prop[];
  fill?: (md: Rendered) => void;
  backlinks?: (host: HTMLElement) => void;
}

export const PREVIEW_CLASSES = 'is-readable-line-width allow-fold-headings allow-fold-lists show-indentation-guide show-properties';

/** `div.markdown-reading-view` with its header, sections and footer (markdown.md §4.1). */
export function readingView(viewContent: HTMLElement, options: ReadingOptions): HTMLElement {
  const reading = div(viewContent, 'markdown-reading-view');
  const preview = div(reading, `markdown-preview-view markdown-rendered node-insert-event ${PREVIEW_CLASSES}`, undefined, { tabindex: -1 });
  const sizer = div(preview, 'markdown-preview-sizer markdown-preview-section');
  div(sizer, 'markdown-preview-pusher', undefined, { style: 'width: 1px; height: 0.1px; margin-bottom: 0px;' });
  const header = div(sizer, 'mod-header mod-ui');
  div(header, 'inline-title', options.title, { contenteditable: 'true', spellcheck: 'false', tabindex: -1, enterkeyhint: 'done' });
  metadataContainer(header, options.props ?? []);
  if (options.props && options.props.length > 0) {
    const frontmatter = div(sizer, 'el-pre mod-frontmatter mod-ui');
    const pre = hide(el(frontmatter, 'pre', 'frontmatter language-yaml'));
    el(pre, 'code', 'language-yaml is-loaded', options.props.map((prop) => `${prop.key}: …`).join('\n'));
    icon(el(pre, 'button', 'copy-code-button'), 'lucide-copy');
  }
  options.fill?.(new Rendered(sizer, true));
  const footer = div(sizer, 'mod-footer mod-ui');
  const backlinks = div(footer, 'embedded-backlinks');
  options.backlinks?.(backlinks);
  return reading;
}
