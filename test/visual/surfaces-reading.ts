// Reading-view surfaces: rendered Markdown inside the active leaf (markdown.md §4).
import { add, div, el, icon, make, span, type Part } from './dom';
import {
  AUDIO_URL,
  br,
  CALLOUT_ICONS,
  code,
  del,
  em,
  fnref,
  ilink,
  imageEmbed,
  imageUrl,
  kbd,
  mark,
  mathInline,
  noteEmbed,
  SAMPLE_PROPS,
  strong,
  sub,
  sup,
  tag,
  xlink,
  type Rendered,
  type Token,
} from './markdown';
import { backdrop } from './surfaces-shell';
import type { Surface } from './surfaces';
import { ARABIC, LONG_URL, longWord, paragraph, sentence } from './text';

function reading(title: string, fill: (md: Rendered) => void, extra: { props?: typeof SAMPLE_PROPS; backlinks?: (host: HTMLElement) => void } = {}): Surface {
  return () => {
    backdrop({ note: { mode: 'preview', title, props: extra.props, fill, backlinks: extra.backlinks } });
  };
}

// --- text ---------------------------------------------------------------------------------------

function text(md: Rendered): void {
  md.heading(1, ['Heading one: çatı bahçesi']);
  md.p(
    'Plain text with ', strong('strong'), ', ', em('emphasis'), ', ', strong(em('both')), ', ', del('struck out'), ', ', mark('a highlight'), ', coloured ones (',
    mark('red', 'red'), ' ', mark('orange', 'orange'), ' ', mark('yellow', 'yellow'), ' ', mark('green', 'green'), ' ', mark('blue', 'blue'), ' ', mark('purple', 'purple'),
    '), ', code('inline code'), ', keys ', kbd('⌘'), ' + ', kbd('K'), ', H', sub('2'), 'O and E = mc', sup('2'), '.',
  );
  md.heading(2, ['Heading two with ', code('code'), ' and a ', ilink('Sulama planı', { alias: 'link' })], { source: 'Heading two with `code` and a [[Sulama planı|link]]' });
  md.p(
    'Links: ', ilink('Sulama planı'), ', ', ilink('Sulama planı#Haftalık tablo', { alias: 'with an alias' }), ', ', ilink('Kompost günlüğü', { unresolved: true }), ', ',
    xlink('https://example.org/toprak', 'an external link'), ', ', xlink('https://example.org'), '. Tags: ', tag('bahçe'), ' ', tag('saha/ölçüm'), ' ', tag('review'),
    '. Footnotes', fnref(1, '1'), ' and', fnref(2, 'uzun-not'), '.',
  );
  md.heading(3, ['Heading three'], { collapsed: true });
  md.heading(4, ['Heading four: İstanbul, Iğdır, Şırnak']);
  md.heading(5, ['Heading five']);
  md.heading(6, ['Heading six']);
  md.p('A long address that cannot break: ', xlink(LONG_URL), ' followed by a word of the same kind: ', longWord(120), '.');
  md.p(ARABIC);
  md.p(sentence(1), br(), '\n', 'A second line after a hard break.');
  md.hr();
  md.p(paragraph(2));
}

// --- lists --------------------------------------------------------------------------------------

function lists(md: Rendered): void {
  md.heading(3, ['Bullets']);
  md.list({
    items: [
      {
        parts: ['Level one'],
        children: {
          items: [
            {
              parts: ['Level two with ', strong('bold'), ' and ', ilink('Sulama planı')],
              children: {
                items: [
                  { parts: ['Level three'], children: { items: [{ parts: ['Level four, the deepest item of this list'] }] } },
                  { parts: ['Another at level three'] },
                ],
              },
            },
            { parts: ['Collapsed item'], collapsed: true, children: { items: [{ parts: ['Hidden child'] }] } },
          ],
        },
      },
      { parts: ['A long item that reads like a definition. ', sentence(0), ' ', sentence(4)] },
      { parts: [ARABIC], dir: 'auto' },
    ],
  });
  md.heading(3, ['Numbers']);
  md.list({
    ordered: true,
    start: 9,
    items: [
      { parts: ['Ninth step'], children: { ordered: true, items: [{ parts: ['Nested first'] }, { parts: ['Nested second'], children: { items: [{ parts: ['Bullet inside numbers'] }] } }] } },
      { parts: ['Tenth step, where the marker gets wider'] },
      { parts: ['Eleventh step'] },
    ],
  });
  md.heading(3, ['Tasks']);
  md.list({
    items: [
      { parts: ['To do'], task: ' ' },
      { parts: ['Done'], task: 'x' },
      { parts: ['In progress'], task: '/' },
      { parts: ['Cancelled'], task: '-' },
      { parts: ['Forwarded'], task: '>' },
      { parts: ['Important'], task: '!' },
      { parts: ['Question'], task: '?', children: { items: [{ parts: ['Nested open task'], task: ' ' }, { parts: ['Nested plain item'] }] } },
    ],
  });
  md.heading(3, ['Loose list']);
  md.list({ loose: true, items: [{ parts: [sentence(2)] }, { parts: ['Loose task'], task: 'x' }, { parts: [sentence(5)] }] });
  md.heading(3, ['Quotes']);
  md.blockquote((quote) => {
    add(el(quote, 'p'), sentence(6), ' ', em('— a gardener'));
    const nested = el(quote, 'blockquote', '', undefined, { dir: 'auto' });
    add(el(nested, 'p'), 'A quote inside the quote. ', sentence(7));
    md.listInto(nested, { items: [{ parts: ['A list inside the nested quote'] }] });
    add(el(quote, 'p'), 'Back at the first level.');
  });
}

// --- callouts -----------------------------------------------------------------------------------

function callouts(md: Rendered): void {
  md.callout({ type: 'note', icon: 'lucide-pencil', title: ['Foldable, open'], fold: '+', body: (_c, inner) => inner.p(sentence(0)) });
  md.callout({ type: 'tip', icon: 'lucide-flame', title: ['Foldable, collapsed'], fold: '-', body: (_c, inner) => inner.p(sentence(1)) });
  md.callout({
    type: 'question',
    icon: 'help-circle',
    title: ['Nested'],
    body: (content, inner) => {
      inner.p('Outer body.');
      inner.callout({ type: 'success', icon: 'lucide-check', title: ['Inner callout'], body: (_c, deep) => deep.p('Inner body with ', code('code'), '.') }, content);
    },
  });
  md.callout({ type: 'info', icon: 'lucide-info', title: ['Without a body'] });
  md.callout({
    type: 'warning',
    icon: 'lucide-alert-triangle',
    title: ['A long title that has to wrap: ', sentence(3), ' ', strong('It also has bold text'), ' and a ', ilink('Sulama planı', { alias: 'link' })],
    metadata: 'geniş',
    body: (_c, inner) => inner.p('Body.'),
  });
  md.callout({ type: 'bahçe-notu', icon: 'lucide-pencil', title: ['Custom unknown type'], body: (_c, inner) => inner.p('Falls back to the default colour and icon.') });
  for (const [types, iconId] of CALLOUT_ICONS) {
    const type = types[0] as string;
    md.callout({
      type,
      icon: iconId,
      title: [type.charAt(0).toUpperCase() + type.slice(1)],
      body: (_c, inner) => inner.p(types.length > 1 ? `Also written as ${types.slice(1).join(', ')}.` : 'Kısa bir gövde metni.'),
    });
  }
}

// --- code, tables, math -------------------------------------------------------------------------

const TS_SAMPLE: Token[] = [
  ['comment', '// Sulama süresini hesaplar'], '\n',
  ['keyword', 'export'], ' ', ['keyword', 'class'], ' ', ['class-name', 'Schedule'], ' ', ['punctuation', '{'], '\n  ',
  ['keyword', 'private'], ' ', ['keyword', 'readonly'], ' minutes', ['operator', ':'], ' ', ['builtin', 'number'], ' ', ['operator', '='], ' ', ['number', '45'], ['punctuation', ';'], '\n  ',
  ['function', 'next'], ['punctuation', '('], 'day', ['operator', ':'], ' ', ['builtin', 'string'], ['punctuation', ')'], ['operator', ':'], ' ', ['builtin', 'boolean'], ' ', ['punctuation', '{'], '\n    ',
  ['keyword', 'const'], ' pattern ', ['operator', '='], ' ', ['regex', '/^(sal|per)/i'], ['punctuation', ';'], '\n    ',
  ['keyword', 'return'], ' pattern', ['punctuation', '.'], ['function', 'test'], ['punctuation', '('], 'day', ['punctuation', ')'], ' ', ['operator', '&&'], ' ', ['keyword', 'this'], ['punctuation', '.'], ['property', 'minutes'], ' ', ['operator', '>'], ' ', ['number', '0'], ' ', ['operator', '||'], ' ', ['boolean', 'false'], ['punctuation', ';'], '\n  ',
  ['punctuation', '}'], '\n', ['punctuation', '}'], '\n',
  ['keyword', 'const'], ' label ', ['operator', '='], ' ', ['string', "'çarşamba öğleden sonra'"], ['punctuation', ';'], ' ', ['variable', '$total'],
];

const CSS_SAMPLE: Token[] = [
  ['selector', '.garden-card:hover'], ' ', ['punctuation', '{'], '\n  ',
  ['property', 'color'], ['punctuation', ':'], ' ', ['function', 'rgb'], ['punctuation', '('], ['number', '42'], ' ', ['number', '111'], ' ', ['number', '78'], ['punctuation', ')'], ' ', ['important', '!important'], ['punctuation', ';'], '\n  ',
  ['property', 'padding'], ['punctuation', ':'], ' ', ['number', '12'], 'px ', ['variable', 'var(--size-4-2)'], ['punctuation', ';'], '\n',
  ['punctuation', '}'],
];

const HTML_SAMPLE: Token[] = [
  ['tag', '<section'], ' ', ['attr-name', 'class'], ['attr-value', '="plot"'], ' ', ['attr-name', 'data-bed'], ['attr-value', '="north-east"'], ['tag', '>'], '\n  ',
  ['tag', '<h2>'], 'Kuzeydoğu yatağı', ['tag', '</h2>'], '\n  ',
  ['comment', '<!-- ölçümler haftalık girilir -->'], '\n',
  ['tag', '</section>'],
];

const DIFF_SAMPLE: Token[] = [
  ['coord', '@@ -3,4 +3,4 @@'], '\n',
  ' watering:\n',
  ['deleted', '-  time: "14:00"'], '\n',
  ['inserted', '+  time: "16:00"'], '\n',
  ' minutes: 45',
];

function codeAndTables(md: Rendered): void {
  md.codeBlock('ts', TS_SAMPLE);
  md.codeBlock('css', CSS_SAMPLE);
  md.codeBlock('html', HTML_SAMPLE);
  md.codeBlock('diff', DIFF_SAMPLE);
  md.codeBlock(null, ['a block without a language\n  keeps its indentation']);
  md.codeBlock('text', [`one very long line: ${sentence(0)} ${sentence(2)} ${sentence(4)} ${longWord(120)}`]);
  md.table([['Yatak'], ['Bitki'], ['Adet']], [[['Kuzey'], ['Domates'], ['12']], [['Güney'], ['Biber'], ['8']]]);
  md.table(
    [['Left'], ['Centre'], ['Right']],
    [
      [['ışık'], [code('lux')], ['18.400']],
      [['nem'], [strong('yüzde')], ['62']],
    ],
    ['left', 'center', 'right'],
  );
  const columns = ['Hafta', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar', 'Ortalama', 'En yüksek değer', 'En düşük değer', 'Açıklama'];
  md.table(
    columns.map((name) => [name]),
    [1, 2, 3].map((week) => columns.map((_name, index): Part[] => [index === 0 ? `${week}. hafta` : index === 11 ? 'Gölge uzadıkça değerler düşüyor, ölçüm saati sabit.' : String(18000 - week * 700 - index * 130)])),
  );
  md.p('Inline math ', mathInline('E = mc^2'), ' sits in the sentence, and ', mathInline('\\sum_{i=1}^{n} x_i'), ' as well.');
  md.mathBlock('\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}');
  md.mermaid('flowchart LR: Tohum → Fide → Dikim → Hasat');
}

// --- embeds and footnotes -----------------------------------------------------------------------

function embeds(md: Rendered): void {
  md.p(noteEmbed('span', 'Sulama planı', { shape: 'view', fill: (inner) => { inner.heading(2, ['Haftalık tablo']); inner.p(sentence(1)); } }));
  md.p(noteEmbed('span', 'Sulama planı#Haftalık tablo', { shape: 'view', heading: { text: 'Haftalık tablo', level: 2 }, fill: (inner) => { inner.p(sentence(4)); } }));
  md.p('An image in a sentence ', imageEmbed('span', 'çatı-krokisi.png', { width: 120 }), ' and one alone:');
  md.p(imageEmbed('span', 'ışık-ölçümü.png'));
  md.p(make('img', '', [], { src: imageUrl(320, 120, 'external'), alt: 'External image', referrerpolicy: 'no-referrer' }));
  const audio = make('span', 'internal-embed media-embed audio-embed is-loaded', [], { src: 'toplantı-kaydı.m4a', alt: 'toplantı-kaydı.m4a' });
  el(audio, 'audio', '', undefined, { controls: '', controlslist: 'nodownload', src: AUDIO_URL });
  md.p(audio);
  const video = make('span', 'internal-embed media-embed video-embed is-loaded', [], { src: 'dikim.mp4', alt: 'dikim.mp4' });
  el(video, 'video', '', undefined, { controls: '', preload: 'metadata', src: AUDIO_URL });
  md.p(video);
  const generic = make('span', 'internal-embed file-embed mod-generic is-loaded', [], { src: 'bütçe-2026.xlsx', alt: 'bütçe-2026.xlsx' });
  const title = div(generic, 'file-embed-title');
  icon(span(title, 'file-embed-icon'), 'lucide-file');
  add(title, 'bütçe-2026.xlsx');
  md.p(generic);
  md.p(make('span', 'internal-embed file-embed mod-empty is-loaded', ['“Kompost günlüğü” is not created yet. Click to create.'], { src: 'Kompost günlüğü', alt: 'Kompost günlüğü' }));
  md.p(make('span', 'internal-embed file-embed mod-empty-attachment is-loaded', ['“eksik-fotoğraf.png” could not be found.'], { src: 'eksik-fotoğraf.png', alt: 'eksik-fotoğraf.png' }));
  md.p('Text with two notes', fnref(1, '1'), ' in it', fnref(2, 'uzun-not'), '.');
  md.footnotes([
    ['The first note, short.'],
    ['The second note is longer. ', sentence(6), ' ', xlink('https://example.org/kaynak', 'A source'), '.'],
  ]);
}

function embeddedBacklinks(host: HTMLElement): void {
  // Section 4.3 names only the container; the content has the shape of the backlinks pane.
  const pane = div(host, 'backlink-pane');
  const header = div(pane, 'tree-item-self is-clickable', undefined, { 'aria-label': 'Click to collapse', 'data-tooltip-position': 'left' });
  icon(span(header, 'tree-item-icon collapse-icon'), 'right-triangle');
  div(header, 'tree-item-inner', 'Linked mentions');
  span(div(header, 'tree-item-flair-outer'), 'tree-item-flair', '1');
  const children = div(div(pane, 'search-result-container'), 'search-results-children');
  const item = div(children, 'tree-item search-result');
  const self = div(item, 'tree-item-self search-result-file-title is-clickable', undefined, { draggable: 'true' });
  icon(div(self, 'tree-item-icon collapse-icon'), 'right-triangle');
  div(self, 'tree-item-inner', 'Sulama planı');
  span(div(self, 'tree-item-flair-outer'), 'tree-item-flair', '1');
  const match = div(div(item, 'search-result-file-matches'), 'search-result-file-match tappable');
  span(match, '', 'Ayrıntılar için ');
  span(match, 'search-result-file-matched-text', 'Şehir bahçesi günlüğü');
  span(match, '', ' notuna bak.');
}

export const READING_SURFACES: Record<string, Surface> = {
  'reading-text': reading('Şehir bahçesi günlüğü', text, { props: SAMPLE_PROPS }),
  'reading-lists': reading('Lists and quotes', lists),
  'reading-callouts': reading('Callouts', callouts),
  'reading-code': reading('Code, tables, math', codeAndTables),
  'reading-embeds': reading('Embeds and footnotes', embeds, { backlinks: embeddedBacklinks }),
};
