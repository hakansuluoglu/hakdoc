// Editor surfaces: Source mode (editor.md §5-6) and Live Preview (editor.md §7) as plain DOM.
import { add, div, el, icon, make, span } from './dom';
import { buffer, embedActions, foldIndicator, foldPlaceholder, hidden, listIndent, t, type Editor, type Tok } from './editor';
import { imageEmbed, noteEmbed, Rendered, SAMPLE_PROPS } from './markdown';
import { backdrop } from './surfaces-shell';
import type { Surface } from './surfaces';
import { ARABIC, sentence } from './text';

// Class strings exactly as the tables of editor.md §5.5 list them (the helper adds `cm-`).
const FM = 'hmd-frontmatter';
const FM_KEY = 'atom hmd-frontmatter';
const FM_META = 'hmd-frontmatter meta';
const header = (n: number): string => `header header-${n}`;
const headerMark = (n: number): string => `formatting formatting-header formatting-header-${n} header header-${n}`;
const UL = (level: number): string => `formatting formatting-list formatting-list-ul list-${level}`;
const OL = (level: number): string => `formatting formatting-list formatting-list-ol list-${level}`;
const quoteMark = (n: number): string => `formatting formatting-quote formatting-quote-${n} quote quote-${n}`;
const CB = 'hmd-codeblock';
const FENCE = 'formatting formatting-code-block hmd-codeblock';
const CODE_BEGIN = 'HyperMD-codeblock HyperMD-codeblock-begin HyperMD-codeblock-begin-bg HyperMD-codeblock-bg';
const CODE_BODY = 'HyperMD-codeblock HyperMD-codeblock-bg';
const CODE_END = 'HyperMD-codeblock HyperMD-codeblock-bg HyperMD-codeblock-end HyperMD-codeblock-end-bg';
const SEP_OUTER = 'hmd-table-sep hmd-table-sep-dummy';
const sep = (column: number): string => `hmd-table-sep hmd-table-sep-${column}`;
const LINK_OPEN = 'formatting-link formatting-link-start';
const LINK_CLOSE = 'formatting-link formatting-link-end';
const LINK_MARK = 'formatting formatting-link link';
const URL_MARK = 'formatting formatting-link-string string url';
const tagTokens = (name: string): Tok[] => {
  const id = name.replace(/[^A-Za-z0-9_-]/g, '');
  return [['#', `formatting formatting-hashtag hashtag hashtag-begin meta tag-${id}`], [name, `hashtag hashtag-end meta tag-${id}`]];
};

/** The body lines of the fenced sample: every legacy token name the brief lists. */
function codeLines(editor: Editor): void {
  editor.line(CODE_BODY, [['// sulama süresi, dakika', `comment ${CB}`]]);
  editor.line(CODE_BODY, [['@scheduled', `${CB} meta`], [' ', CB], ['export', `${CB} keyword`], [' ', CB], ['const', `${CB} keyword`], [' ', CB], ['minutes', `def ${CB}`], [': ', CB], ['number', `${CB} type`], [' ', CB], ['=', `${CB} operator`], [' ', CB], ['45', `${CB} number`], [';', CB]]);
  editor.line(CODE_BODY, [['function', `${CB} keyword`], [' ', CB], ['next', `def ${CB}`], ['(', CB], ['day', `def ${CB}`], [') {', CB]]);
  editor.line(CODE_BODY, [['  ', CB], ['console', `${CB} builtin`], ['.', CB], ['log', `${CB} property`], ['(', CB], ['day', `${CB} variable-2`], [', ', CB], ["'çarşamba'", `${CB} string`], [', ', CB], ['true', `atom ${CB}`], [');', CB]]);
  editor.line(CODE_BODY, [['  ', CB], ['return', `${CB} keyword`], [' ', CB], ['<', `${CB} tag`], ['Plot', `${CB} tag`], [' ', CB], ['bed', `attribute ${CB}`], ['=', CB], ['"north"', `${CB} string`], [' />', `${CB} tag`], [';', CB]]);
  editor.line(CODE_BODY, [['}', CB]]);
}

function sourceLines(editor: Editor): void {
  const plain = { dir: null };
  editor.line('', [['---', `def ${FM}`]], plain);
  editor.line('', [['summary', FM_KEY], [': ', FM_META], ['Notes on the shared roof garden', FM]], plain);
  editor.line('', [['tags', FM_KEY], [': ', FM_META], ['[', FM_META], ['bahçe', FM], [', ', FM_META], ['review', FM], [']', FM_META]], plain);
  editor.line('', [['plots', FM_KEY], [': ', FM_META], ['14', `${FM} number`]], plain);
  editor.line('', [['published', FM_KEY], [': ', FM_META], ['true', `${FM} keyword`]], plain);
  editor.line('', [['title', FM_KEY], [': ', FM_META], ['"Çatı günlüğü"', `${FM} string`], [' ', FM], ['# yorum', `comment ${FM}`]], plain);
  editor.line('', [['---', `def ${FM}`]], plain);

  editor.line('HyperMD-header HyperMD-header-1', [['# ', headerMark(1)], ['Heading one: çatı bahçesi', header(1)]]);
  editor.line('HyperMD-header HyperMD-header-2', [buffer(), foldIndicator(), ['## ', headerMark(2)], ['Heading two with a fold arrow', header(2)]]);
  editor.line('HyperMD-header HyperMD-header-3', [buffer(), foldIndicator(true), ['### ', headerMark(3)], ['Heading three, folded', header(3)], foldPlaceholder(), buffer()]);
  editor.line('HyperMD-header HyperMD-header-4', [['#### ', headerMark(4)], ['Heading four ', header(4)], ['#', `formatting formatting-hashtag hashtag hashtag-begin ${header(4)} meta tag-review`], ['review', `hashtag hashtag-end ${header(4)} meta tag-review`]]);
  editor.line('HyperMD-header HyperMD-header-5', [['##### ', headerMark(5)], ['Heading five', header(5)]]);
  editor.line('HyperMD-header HyperMD-header-6', [['###### ', headerMark(6)], ['Heading six', header(6)]]);
  editor.blank();

  const selected = t('strong text', 'strong');
  const emphasis = editor.line('', [
    'Plain, ',
    ['*', 'em formatting formatting-em'], ['emphasis', 'em'], ['*', 'em formatting formatting-em formatting-em-end'], ', ',
    ['**', 'formatting formatting-strong strong'], selected, ['**', 'formatting formatting-strong formatting-strong-end strong'], ', ',
    ['***', 'em formatting formatting-em formatting-strong strong'], ['both', 'em strong'], ['***', 'em formatting formatting-em formatting-em-end formatting-strong formatting-strong-end strong'], ', ',
    ['~~', 'formatting formatting-strikethrough strikethrough'], ['struck', 'strikethrough'], ['~~', 'formatting formatting-strikethrough formatting-strikethrough-end strikethrough'], ', ',
    ['==', 'formatting formatting-highlight highlight'], ['highlight', 'highlight'], ['==', 'formatting formatting-highlight formatting-highlight-end highlight'], ', ',
    ['==🔴', 'formatting formatting-highlight highlight highlight-red'], ['red', 'highlight highlight-red'], ['==', 'formatting formatting-highlight formatting-highlight-end highlight highlight-red'], ', ',
    ['`', 'formatting formatting-code inline-code'], ['inline code', 'inline-code'], ['`', 'formatting formatting-code formatting-code-end inline-code'], ', ',
    ['\\', 'formatting-escape hmd-escape-backslash'], ['*', 'escape hmd-escape-char'], 'escaped',
    [' ', 'trailing-space-a'], [' ', 'trailing-space-new-line'],
  ]);
  editor.select(selected, emphasis.childNodes[8] as Node);

  editor.line('', [
    ['[[', LINK_OPEN], ['Sulama planı', 'hmd-internal-link'], [']]', LINK_CLOSE], ' ',
    ['[[', LINK_OPEN], ['Sulama planı#Haftalık tablo', 'hmd-internal-link link-has-alias'], ['|', 'hmd-internal-link link-alias-pipe'], ['the plan', 'hmd-internal-link link-alias'], [']]', LINK_CLOSE], ' ',
    ['[', LINK_MARK], ['a source', 'link'], [']', LINK_MARK], ['(', URL_MARK], ['https://example.org/toprak "Title"', 'string url'], [')', URL_MARK], ' ',
    ['https://example.org/bare-address', 'url'], ' ',
    ['<', LINK_MARK], ['https://example.org/auto', 'link url'], ['>', LINK_MARK],
  ]);
  editor.line('', [
    ['!', 'formatting formatting-image image image-marker'], ['[', 'formatting formatting-image image image-alt-text link'], ['Roof sketch', 'image image-alt-text link'], [']', 'formatting formatting-image image image-alt-text link'],
    ['(', URL_MARK], ['çatı-krokisi.png', 'string url'], [')', URL_MARK], ' ',
    ['![[', 'formatting-embed formatting-link formatting-link-start'], ['ışık-ölçümü.png', 'hmd-embed hmd-internal-link link-has-alias'], ['|', 'hmd-embed hmd-internal-link link-alias-pipe'], ['120', 'hmd-embed hmd-internal-link link-alias'], [']]', LINK_CLOSE],
  ]);
  const cursorLine = editor.line(
    '',
    ['Tags ', ...tagTokens('bahçe'), ' ', ...tagTokens('saha/ölçüm'), ', a footnote', ['[^', 'footref formatting formatting-link formatting-link-start hmd-barelink'], ['1', 'footref hmd-barelink'], [']', 'footref formatting formatting-link formatting-link-end hmd-barelink'],
      ', an inline one', ['^[', 'footref formatting-inline-footnote inline-footnote inline-footnote-start'], ['kısa not', 'footref inline-footnote'], [']', 'footref formatting-inline-footnote inline-footnote inline-footnote-end'],
      ' and the cursor here'],
    { active: true },
  );
  editor.cursorAfter(cursorLine);
  editor.line('', [ARABIC], { dir: 'rtl' });
  editor.blank();

  editor.line('HyperMD-footnote', [['[^', 'formatting formatting-link hmd-barelink hmd-footnote link'], ['1', 'hmd-barelink hmd-footnote link'], [']:', 'formatting formatting-link hmd-barelink hmd-footnote link'], ' The footnote definition text.']);
  editor.line('HyperMD-footnote', [['[', 'formatting formatting-link hmd-barelink hmd-footnote link'], ['kaynak', 'hmd-barelink hmd-footnote link'], [']:', 'formatting formatting-link hmd-barelink hmd-footnote link'], ' ', ['https://example.org/kaynak', 'hmd-footnote-url url'], ' ', ['"Kaynak"', 'hmd-footnote-url-title']]);
  editor.blank();

  const q1 = t('> ', quoteMark(1));
  editor.line('HyperMD-quote HyperMD-quote-1', [q1, ['A quote with ', 'quote quote-1'], ['**', 'formatting formatting-strong quote quote-1 strong'], ['bold', 'quote quote-1 strong'], ['**', 'formatting formatting-strong formatting-strong-end quote quote-1 strong']], { hang: q1 });
  const q2 = t('> ', quoteMark(2));
  editor.line('HyperMD-quote HyperMD-quote-2', [['> ', quoteMark(1)], q2, ['Second level. ', 'quote quote-2'], [sentence(0), 'quote quote-2']], { hang: q2 });
  editor.line('HyperMD-quote HyperMD-quote-2 HyperMD-quote-lazy', [['a lazy continuation line', 'quote quote-2']]);
  editor.blank();
  const callout = t('> [!warning]- ', 'formatting formatting-quote formatting-quote-1 hmd-callout quote quote-1');
  editor.line('HyperMD-callout HyperMD-quote HyperMD-quote-1', [callout, ['Dikkat: don saatleri', 'quote quote-1']], { hang: callout });
  const calloutBody = t('> ', quoteMark(1));
  editor.line('HyperMD-quote HyperMD-quote-1', [calloutBody, [sentence(1), 'quote quote-1']], { hang: calloutBody });
  editor.blank();

  const l1 = t('- ', UL(1));
  editor.line('HyperMD-list-line HyperMD-list-line-1', [buffer(), foldIndicator(), l1, ['Level one with ', 'list-1'], ['[[', `${LINK_OPEN} list-1`], ['Sulama planı', 'hmd-internal-link list-1'], [']]', `${LINK_CLOSE} list-1`]], { hang: l1 });
  const l2 = t('- ', UL(2));
  editor.line('HyperMD-list-line HyperMD-list-line-2', [listIndent(1), l2, ['Level two. ', 'list-2'], [sentence(2), 'list-2']], { hang: l2 });
  const l2b = listIndent(1);
  editor.line('HyperMD-list-line HyperMD-list-line-2 HyperMD-list-line-nobullet', [l2b, ['  a continuation line of the same item', 'list-2']], { hang: l2b });
  const l3 = t('1. ', OL(3));
  editor.line('HyperMD-list-line HyperMD-list-line-3', [listIndent(2), l3, ['Level three, numbered', 'list-3']], { hang: l3 });
  const tasks: Array<[status: string, label: string]> = [[' ', 'To do'], ['x', 'Done'], ['/', 'In progress'], ['?', 'Question']];
  for (const [status, label] of tasks) {
    const marker = t('- ', UL(1));
    editor.line('HyperMD-list-line HyperMD-list-line-1 HyperMD-task-line', [marker, [`[${status}]`, `formatting formatting-task list-1 ${status === ' ' ? 'meta' : 'property'}`], [` ${label}`, 'list-1']], { hang: marker });
  }
  editor.blank();

  editor.line(CODE_BEGIN, [['```ts', FENCE]]);
  codeLines(editor);
  editor.line(CODE_END, [['```', FENCE]]);
  editor.line('', [['    indented code', 'hmd-indented-code inline-code']]);
  editor.blank();

  const row = (index: number, cells: string[]): void => {
    const toks: Tok[] = [['|', SEP_OUTER]];
    cells.forEach((cell, column) => toks.push(` ${cell} `, ['|', column === cells.length - 1 ? SEP_OUTER : sep(column)]));
    editor.line(`HyperMD-table-2 HyperMD-table-row HyperMD-table-row-${index}`, toks);
  };
  row(0, ['Yatak', 'Bitki', 'Adet']);
  row(1, ['---', ':---:', '---:']);
  row(2, ['Kuzey', 'Domates', '12']);
  editor.blank();

  editor.line('', ['Inline math ', ['$', 'formatting formatting-math formatting-math-begin keyword math'], ['E', 'math variable-2'], [' = mc^', 'math'], ['2', 'math number'], ['$', 'formatting formatting-math formatting-math-end keyword math math-'], ' in a sentence.']);
  editor.line('HyperMD-math', [['$$', 'formatting formatting-math formatting-math-begin keyword math math-block']]);
  editor.line('HyperMD-math', [['\\int', 'math tag'], ['_0^', 'math'], ['\\infty', 'math tag'], [' e^{-x^', 'math'], ['2', 'math number'], ['}', 'math']]);
  editor.line('HyperMD-math', [['$$', 'formatting formatting-math formatting-math-end keyword math math-']]);
  editor.line('', [['%%', 'comment comment-start formatting'], [' a remark that readers never see ', 'comment'], ['%%', 'comment comment-end formatting']]);
  editor.line('HyperMD-hr HyperMD-hr-bg', [['---', 'hr']]);
  editor.line('', ['A paragraph with a block id ', ['^ölçüm-1', 'blockid']]);
  editor.line('', [['<', 'bracket hmd-html-begin tag'], ['div', 'tag'], ' ', ['class', 'attribute'], '=', ['"not"', 'string'], ['>', 'bracket tag'], 'HTML içeriği', ['</', 'bracket tag'], ['div', 'tag'], ['>', 'bracket hmd-html-end tag']]);
  editor.line('', [['<!-- an HTML comment -->', 'comment']]);
}

// --- Live Preview -------------------------------------------------------------------------------

const underline = (text: string): HTMLSpanElement => make('span', 'cm-underline', [text], { tabindex: -1, draggable: 'true' });

function internalLink(text: string, unresolved = false): HTMLSpanElement {
  const link = make('span', 'cm-hmd-internal-link');
  (unresolved ? span(link, 'is-unresolved') : link).appendChild(underline(text));
  return link;
}

function taskLabel(status: string): HTMLLabelElement {
  const label = make('label', 'task-list-label', [], { contenteditable: 'false' });
  const box = label.createEl('input', { cls: 'task-list-item-checkbox', type: 'checkbox', attr: { 'data-task': status } });
  box.checked = status !== ' ';
  return label;
}

function calloutWidget(): HTMLDivElement {
  const widget = make('div', 'cm-embed-block cm-callout', [], { contenteditable: 'false', tabindex: -1 });
  const rendered = div(widget, 'markdown-rendered show-indentation-guide');
  new Rendered(rendered, false).callout({ type: 'warning', icon: 'lucide-alert-triangle', title: ['Dikkat: don saatleri'], fold: '+', body: (_c, inner) => inner.p(sentence(1)) });
  embedActions(widget);
  return widget;
}

function tableWidget(): HTMLDivElement {
  const widget = make('div', 'cm-embed-block cm-table-widget markdown-rendered', [], { contenteditable: 'false', dir: 'ltr' });
  const wrapper = div(widget, 'table-wrapper');
  const table = el(wrapper, 'table', 'table-editor');
  const head = el(el(table, 'thead'), 'tr');
  ['Yatak', 'Bitki', 'Adet'].forEach((label, column) => {
    const cell = el(head, 'th', '', undefined, { dir: 'ltr' });
    div(cell, 'table-cell-wrapper', label);
    div(cell, 'table-col-drag-handle');
    if (column === 0) div(cell, 'table-row-drag-handle');
  });
  const body = el(table, 'tbody');
  [['Kuzey', 'Domates', '12'], ['Güney', 'Sivri biber, uzun bir hücre metni', '8']].forEach((cells, rowIndex) => {
    const tr = el(body, 'tr');
    cells.forEach((label, column) => {
      const cell = el(tr, 'td', rowIndex === 0 && column === 1 ? 'is-selected' : '', undefined, { dir: 'ltr' });
      div(cell, 'table-cell-wrapper', label);
      if (column === 0) div(cell, 'table-row-drag-handle');
    });
  });
  icon(div(wrapper, 'table-row-btn', undefined, { 'aria-label': 'Add row after' }), 'lucide-plus');
  icon(div(wrapper, 'table-col-btn', undefined, { 'aria-label': 'Add column after' }), 'lucide-plus');
  return widget;
}

function liveLines(editor: Editor): void {
  // Frontmatter: an empty widget; the properties editor above the content stands in for it.
  editor.block(make('div', '', [], { contenteditable: 'false' }), 7);
  editor.line('HyperMD-header HyperMD-header-1', [buffer(), foldIndicator(), hidden(), ['Heading with a hidden marker', header(1)]]);
  editor.line('', [
    'Hidden markers: ', hidden(), ['strong', 'strong'], hidden(), ', ', hidden(), ['emphasis', 'em'], hidden(), ', ', hidden(), ['struck', 'strikethrough'], hidden(), ', ',
    hidden(), ['highlight', 'highlight'], hidden(), ', ', hidden(), ['inline code', 'inline-code'], hidden(), ', math ', make('span', 'math', ['E = mc²']), ' and ',
    make('span', 'cm-html-embed', [make('u', '', ['inline HTML'])], { tabindex: -1 }), '.',
  ]);
  const revealed = editor.line(
    '',
    ['The caret line shows its source: ', ['**', 'formatting formatting-strong strong'], ['bold', 'strong'], ['**', 'formatting formatting-strong formatting-strong-end strong'], ' and ', ['[[', LINK_OPEN], ['Sulama planı', 'hmd-internal-link'], [']]', LINK_CLOSE]],
    { active: true },
  );
  editor.cursorAfter(revealed);
  editor.line('', [
    'Links: ', hidden(), internalLink('Sulama planı'), hidden(), ', ', hidden(), internalLink('with an alias'), hidden(), ', ', hidden(), internalLink('Kompost günlüğü', true), hidden(), ', ',
    hidden(), make('span', 'cm-link', [underline('an external link')]), hidden(), make('span', 'cm-formatting cm-formatting-link-string cm-string cm-url external-link'), ', ',
    make('span', 'cm-url', [underline('https://example.org/bare-address')]), '.',
  ]);
  editor.line('', ['Tags ', ...tagTokens('bahçe'), ' ', ...tagTokens('saha/ölçüm'), ', footnote', ['[^', 'footref formatting formatting-link formatting-link-start hmd-barelink'], ['1', 'footref hmd-barelink'], [']', 'footref formatting formatting-link formatting-link-end hmd-barelink'], ', ', ['%%', 'comment comment-start formatting'], ['remark', 'comment'], ['%%', 'comment comment-end formatting'], ' ', ['^ölçüm-1', 'blockid']]);
  editor.blank();

  const bullet = (level: number): HTMLSpanElement => t('', UL(level), make('span', 'list-bullet', ['-']), ' ');
  const b1 = bullet(1);
  editor.line('HyperMD-list-line HyperMD-list-line-1', [buffer(), foldIndicator(), b1, ['Bullet, level one', 'list-1']], { hang: b1 });
  const b2 = bullet(2);
  editor.line('HyperMD-list-line HyperMD-list-line-2', [listIndent(1), b2, ['Bullet, level two', 'list-2']], { hang: b2 });
  const n1 = t('', OL(1), make('span', 'list-number', ['1. ']));
  editor.line('HyperMD-list-line HyperMD-list-line-1', [n1, ['Numbered item', 'list-1']], { hang: n1 });
  const n2 = t('', OL(1), make('span', 'list-number', ['10. ']));
  editor.line('HyperMD-list-line HyperMD-list-line-1', [n2, ['Numbered item with a wider marker', 'list-1']], { hang: n2 });
  const tasks: Array<[status: string, label: string]> = [[' ', 'To do'], ['x', 'Done'], ['/', 'In progress'], ['-', 'Cancelled'], ['!', 'Important']];
  for (const [status, label] of tasks) {
    const box = taskLabel(status);
    editor.line('HyperMD-list-line HyperMD-list-line-1 HyperMD-task-line', [buffer(), box, [` ${label}`, 'list-1']], { hang: box, attr: { 'data-task': status } });
  }
  editor.blank();

  const transparent = (): HTMLSpanElement => make('span', 'cm-transparent', [t('> ', quoteMark(1))]);
  const q1 = transparent();
  editor.line('HyperMD-quote HyperMD-quote-1', [q1, ['A quote in Live Preview. ', 'quote quote-1'], [sentence(6), 'quote quote-1']], { hang: q1 });
  const border = make('span', 'cm-blockquote-border cm-transparent', ['>']);
  editor.line('HyperMD-quote HyperMD-quote-2', [transparent(), border, [' The second level uses the border widget.', 'quote quote-2']], { hang: border });
  editor.blank();

  editor.block(calloutWidget(), 2);
  editor.blank();
  editor.line(CODE_BEGIN, [hidden(), make('span', 'code-block-flair', ['TypeScript'], { 'aria-label': 'Copy' })]);
  codeLines(editor);
  editor.line(CODE_END, [hidden()]);
  editor.blank();
  editor.block(tableWidget(), 3);
  editor.blank();
  const math = make('div', 'math math-block cm-embed-block', ['∫₀^∞ e^(−x²) dx = √π / 2'], { contenteditable: 'false' });
  embedActions(math);
  editor.block(math, 3);
  const rule = make('div', 'hr cm-line', [], { dir: 'ltr' });
  el(rule, 'br');
  el(rule, 'hr');
  editor.block(rule);

  const image = imageEmbed('div', 'ışık-ölçümü.png', { width: 240 });
  image.setAttribute('contenteditable', 'false');
  embedActions(image);
  editor.line('', [buffer(), image, buffer()]);
  // The editor's embed fills its preview side through MarkdownRenderer.render (seams §3): bare blocks.
  editor.block(noteEmbed('div', 'Sulama planı', { shape: 'render', fill: (inner) => { inner.heading(2, ['Haftalık tablo']); inner.p(sentence(4)); } }));
  const preview = make('div', 'cm-preview-code-block cm-embed-block markdown-rendered cm-lang-mermaid', [], { contenteditable: 'false', tabindex: -1 });
  div(preview, 'mermaid', 'flowchart LR: Tohum → Fide → Dikim → Hasat');
  embedActions(preview);
  editor.block(preview, 4);
  const html = make('div', 'cm-html-embed cm-embed-block', [], { contenteditable: 'false', tabindex: -1 });
  add(el(html, 'details'), make('summary', '', ['An HTML block']), 'Its sanitised content is shown as is.');
  embedActions(html);
  editor.block(html, 3);
  editor.line('', [sentence(3)]);
}

function editing(mode: 'source' | 'live', fill: (editor: Editor) => void): Surface {
  return () => {
    backdrop({
      note: {
        mode,
        props: SAMPLE_PROPS.slice(0, 5),
        actions: [
          { icon: 'lucide-bookmark', label: 'Bookmark', cls: 'mod-bookmark' },
          { icon: 'lucide-book-open', label: 'Current view: editing. Click to read' },
          { icon: 'lucide-more-vertical', label: 'More options' },
        ],
        editor: { focused: true, lineNumbers: mode === 'source', fill },
      },
    });
  };
}

export const EDITOR_SURFACES: Record<string, Surface> = {
  'editor-source': editing('source', sourceLines),
  'editor-live': editing('live', liveLines),
};
