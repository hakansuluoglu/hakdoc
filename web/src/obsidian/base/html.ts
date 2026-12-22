import createDOMPurify, { type Config, type DOMPurify } from 'dompurify';
import TurndownService from 'turndown';

/*
 * HTML in, safe DOM out (`sanitizeHTMLToDom`, `sanitizeHtml`), and HTML in, Markdown out
 * (`htmlToMarkdown`). The sanitiser rules are the observed ones (design/compat/markdown.md 2.15).
 */

/**
 * Per-call sanitiser options. Passed with every call instead of `setConfig`, so a plugin calling
 * `window.DOMPurify.sanitize(html)` with its own options is not affected by ours.
 */
export const SANITIZE_CONFIG: Readonly<Config> = Object.freeze({
  // `obsidian://`, `file://`, `app://` and other app links must survive; script and data URLs are
  // still rejected by the library.
  ALLOW_UNKNOWN_PROTOCOLS: true,
  FORBID_TAGS: ['style'],
  ADD_TAGS: ['iframe'],
  ADD_ATTR: ['frameborder', 'allowfullscreen', 'allow', 'sandbox', 'data-tooltip-position'],
});

const DEFAULT_IFRAME_SANDBOX = 'allow-forms allow-presentation allow-same-origin allow-scripts allow-modals';

const IFRAME_SANDBOX_TOKENS = new Set([
  'allow-forms',
  'allow-modals',
  'allow-popups',
  'allow-presentation',
  'allow-same-origin',
  'allow-scripts',
]);

const IFRAME_ALLOW_TOKENS = new Set([
  'encrypted-media',
  'fullscreen',
  'gamepad',
  'hid',
  'idle-detection',
  'oversized-images',
  'picture-in-picture',
  'sync-xhr',
]);

function filterTokens(value: string, allowed: Set<string>, separator: RegExp, joiner: string): string {
  return value
    .split(separator)
    .map((token) => token.trim())
    // A permissions-policy entry may carry an allow-list after the feature name ("fullscreen *").
    .filter((token) => allowed.has((token.split(/\s+/)[0] ?? '').toLowerCase()))
    .join(joiner);
}

/** Runs after the library has dropped disallowed attributes, on every element it keeps. */
function hardenElement(node: Element): void {
  const name = node.nodeName.toLowerCase();
  if (name === 'a') {
    // Links never navigate the app itself: always a new browsing context, without an opener.
    node.setAttribute('target', '_blank');
    if (!node.hasAttribute('rel')) node.setAttribute('rel', 'noopener nofollow');
  } else if (name === 'iframe') {
    const sandbox = node.getAttribute('sandbox');
    node.setAttribute(
      'sandbox',
      sandbox === null ? DEFAULT_IFRAME_SANDBOX : filterTokens(sandbox, IFRAME_SANDBOX_TOKENS, /\s+/, ' '),
    );
    const allow = node.getAttribute('allow');
    if (allow !== null) node.setAttribute('allow', filterTokens(allow, IFRAME_ALLOW_TOKENS, /;/, '; '));
  }
}

let sanitizer: DOMPurify | null = null;

/**
 * The app's DOMPurify instance, with the link and iframe hardening hooks installed. Hooks apply
 * to every call on the instance; the allow/forbid lists are in {@link SANITIZE_CONFIG} and only
 * apply to calls that pass it (as `sanitizeHtml` and `sanitizeHTMLToDom` do).
 */
export function getSanitizer(): DOMPurify {
  if (!sanitizer) {
    // A dedicated instance: hooks must not leak into the package's shared default instance.
    sanitizer = createDOMPurify(window);
    sanitizer.addHook('afterSanitizeAttributes', (node) => {
      if (node.nodeType === 1) hardenElement(node as Element);
    });
  }
  return sanitizer;
}

/** Sanitises an HTML string with the app's rules and returns the safe HTML string. */
export function sanitizeHtml(html: string): string {
  return getSanitizer().sanitize(String(html ?? ''), { ...SANITIZE_CONFIG });
}

export function sanitizeHTMLToDom(html: string): DocumentFragment {
  const fragment: DocumentFragment | null = getSanitizer().sanitize(String(html ?? ''), {
    ...SANITIZE_CONFIG,
    RETURN_DOM_FRAGMENT: true,
  });
  // The library builds the fragment in an inert document; hand it over owned by the live one.
  return fragment ? document.adoptNode(fragment) : document.createDocumentFragment();
}

/** Publishes the sanitiser as `window.DOMPurify`, where plugins expect to find it. */
export function installHtmlGlobals(win: Window = window): void {
  (win as unknown as { DOMPurify: DOMPurify }).DOMPurify = getSanitizer();
}

// ---------------------------------------------------------------------------------------------
// HTML -> Markdown
// ---------------------------------------------------------------------------------------------

const WIKILINK = /!?\[\[[^[\]\n]+\]\]/g;

function attr(node: Node, name: string): string | null {
  return (node as Element).getAttribute?.(name) ?? null;
}

function hasClass(node: Node, name: string): boolean {
  return (attr(node, 'class') ?? '').split(/\s+/).includes(name);
}

function isTag(node: Node | null | undefined, ...names: string[]): boolean {
  return !!node && names.includes(node.nodeName);
}

function cellAlignment(cell: Element): string {
  const align = (cell.getAttribute('align') ?? (cell as HTMLElement).style?.textAlign ?? '').toLowerCase();
  if (align === 'left') return ':--';
  if (align === 'right') return '--:';
  if (align === 'center') return ':-:';
  return '---';
}

function closestTable(node: Node): HTMLTableElement | null {
  let current: Node | null = node;
  while (current && current.nodeName !== 'TABLE') current = current.parentNode;
  return current as HTMLTableElement | null;
}

function firstRowOf(table: Element | null): Element | null {
  return table?.querySelector('tr') ?? null;
}

function codeLanguage(...nodes: Array<Element | null>): string {
  for (const node of nodes) {
    const match = /(?:^|\s)lang(?:uage)?-(\S+)/.exec(node?.getAttribute('class') ?? '');
    if (match?.[1]) return match[1];
  }
  return '';
}

function isInternalEmbed(node: Node): boolean {
  return hasClass(node, 'internal-embed') && attr(node, 'src') !== null;
}

function embedSyntax(node: Node): string {
  const width = attr(node, 'width');
  const height = attr(node, 'height');
  const size = width ? `|${width}${height ? `x${height}` : ''}` : '';
  return `![[${attr(node, 'src')}${size}]]`;
}

function createTurndown(): TurndownService {
  const service = new TurndownService({
    // An embed placeholder that has not loaded yet has no text, which makes it (and a paragraph
    // holding nothing else) "blank": blank nodes skip the rules, so embeds are rescued here.
    blankReplacement: (_content, node) => {
      const el = node as unknown as Element & { isBlock: boolean };
      const embeds = isInternalEmbed(el) ? [el] : Array.from(el.querySelectorAll?.('.internal-embed[src]') ?? []);
      const text = embeds.map(embedSyntax).join(' ');
      return el.isBlock ? `\n\n${text}\n\n` : text;
    },
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });

  // Text that already is a wikilink or embed stays one; the default would escape its brackets.
  const escapeMarkdown = service.escape.bind(service);
  service.escape = (text: string): string => {
    let out = '';
    let last = 0;
    for (const match of text.matchAll(WIKILINK)) {
      out += escapeMarkdown(text.slice(last, match.index)) + match[0];
      last = match.index + match[0].length;
    }
    return out + escapeMarkdown(text.slice(last));
  };

  service.remove(['script', 'style', 'noscript', 'title', 'head', 'template']);
  // No Markdown syntax exists for these; as inline HTML they keep their meaning.
  service.keep(['iframe', 'audio', 'video', 'sup', 'sub']);

  service.addRule('strikethrough', {
    filter: ['del', 's', 'strike' as keyof HTMLElementTagNameMap],
    replacement: (content) => (content.trim() ? `~~${content}~~` : ''),
  });

  service.addRule('highlight', {
    filter: 'mark',
    replacement: (content) => (content.trim() ? `==${content}==` : ''),
  });

  // `- item` / `1. item` with continuation lines indented to the content column.
  service.addRule('listItem', {
    filter: 'li',
    replacement: (content, node) => {
      const parent = node.parentNode as Element | null;
      let prefix = '- ';
      if (isTag(parent, 'OL') && parent) {
        const start = Number(parent.getAttribute('start') ?? 1) || 1;
        const index = Array.prototype.indexOf.call(parent.children, node);
        prefix = `${start + index}. `;
      }
      const isParagraph = /\n$/.test(content);
      const body =
        content
          .replace(/^\n+/, '')
          .replace(/\n+$/, '')
          // One space after a task marker, however the source spaced the checkbox and its label.
          .replace(/^(\[.\]) +/, '$1 ') + (isParagraph ? '\n' : '');
      return prefix + body.replace(/\n/g, '\n' + ' '.repeat(prefix.length)) + (node.nextSibling ? '\n' : '');
    },
  });

  // Task lists: the checkbox becomes `[ ]` / `[x]`; a custom status character on the item is kept.
  service.addRule('taskCheckbox', {
    filter: (node) => isTag(node, 'INPUT') && attr(node, 'type') === 'checkbox' && isTag(node.parentNode, 'LI', 'P', 'LABEL'),
    replacement: (_content, node) => {
      let item: Node | null = node.parentNode;
      while (item && item.nodeName !== 'LI') item = item.parentNode;
      const status = item ? attr(item, 'data-task') : null;
      const checked = (node as HTMLInputElement).checked || attr(node, 'checked') !== null;
      return `[${status && status.length === 1 ? status : checked ? 'x' : ' '}] `;
    },
  });

  // Any <pre> is a fenced block, with or without an inner <code>.
  service.addRule('fencedPre', {
    filter: 'pre',
    replacement: (_content, node) => {
      const pre = node as Element;
      const inner = isTag(pre.firstElementChild, 'CODE') && pre.children.length === 1 ? pre.firstElementChild : null;
      const code = ((inner ?? pre).textContent ?? '').replace(/\n$/, '');
      let size = 3;
      for (const run of code.match(/^`{3,}/gm) ?? []) size = Math.max(size, run.length + 1);
      const fence = '`'.repeat(size);
      return `\n\n${fence}${codeLanguage(inner, pre)}\n${code}\n${fence}\n\n`;
    },
  });

  service.addRule('internalLink', {
    filter: (node) => isTag(node, 'A') && hasClass(node, 'internal-link'),
    replacement: (content, node) => {
      const target = attr(node, 'data-href') ?? attr(node, 'href') ?? '';
      const text = content.trim();
      if (!target) return text;
      return text && text !== target ? `[[${target}|${text}]]` : `[[${target}]]`;
    },
  });

  service.addRule('tagLink', {
    filter: (node) => isTag(node, 'A') && hasClass(node, 'tag'),
    replacement: (_content, node) => node.textContent ?? '',
  });

  service.addRule('internalEmbed', {
    filter: isInternalEmbed,
    replacement: (_content, node) => embedSyntax(node),
  });

  // Tables. The first row is the header row whether or not it uses <th>, because GFM has no
  // header-less tables and spreadsheet pastes have no <th>.
  service.addRule('tableCell', {
    filter: ['th', 'td'],
    replacement: (content, node) => {
      const text = content.trim().replace(/\s*\n+\s*/g, '<br>').replace(/(?<!\\)\|/g, '\\|');
      return (node.previousElementSibling ? '' : '|') + ` ${text} |`;
    },
  });

  service.addRule('tableRow', {
    filter: 'tr',
    replacement: (content, node) => {
      const row = node as Element;
      let line = `\n${content}`;
      if (firstRowOf(closestTable(row)) === row) {
        const cells = Array.from(row.children).filter((child) => isTag(child, 'TH', 'TD'));
        line += `\n|${cells.map((cell) => ` ${cellAlignment(cell)} |`).join('')}`;
      }
      return line;
    },
  });

  service.addRule('tableSection', {
    filter: ['thead', 'tbody', 'tfoot'],
    replacement: (content) => content,
  });

  service.addRule('tableCaption', {
    filter: 'caption',
    replacement: () => '',
  });

  service.addRule('table', {
    filter: 'table',
    replacement: (content, node) => {
      const rows = content.replace(/^\n+/, '').replace(/\n+$/, '');
      if (!rows) return '';
      const caption = (node as Element).querySelector('caption')?.textContent?.trim();
      return `\n\n${caption ? `${service.escape(caption)}\n\n` : ''}${rows}\n\n`;
    },
  });

  return service;
}

let turndown: TurndownService | null = null;

/**
 * Converts HTML to Obsidian-flavoured Markdown: ATX headings, `-` bullets, fenced code, GFM tables,
 * `~~strikethrough~~`, `==highlight==`, task list items, and wikilinks for the app's own internal
 * links and embeds. Node input is not modified.
 */
export function htmlToMarkdown(html: string | HTMLElement | Document | DocumentFragment): string {
  if (html === null || html === undefined || html === '') return '';
  turndown ??= createTurndown();
  return turndown.turndown(html as string | TurndownService.Node);
}
