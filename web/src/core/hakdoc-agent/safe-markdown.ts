// What a model writes is rendered as Markdown, and Markdown can make the browser do things by
// itself: a remote image is requested the moment it is rendered, and a code block in a language a
// plugin handles is handed to that plugin. A note with hidden instructions could have the model put
// note text into such an address, with no click by anyone. So an answer is rewritten before it is
// rendered: whatever would load from another site, or start a processor, is broken up so that it
// renders as plain text or as a link that only does something when the user follows it. Links stay
// links, and images and embeds of the vault itself still show.
//
// The rewrite does not try to tell code from text (a scanner that disagrees with the real parser
// about that would leave a gap). It marks every risky construct, wherever it stands, by inserting
// one private-use character; inside code that character ends up in a text node and is taken out
// again after rendering (`stripMarkers`), so code samples show exactly what the model wrote.

/** Inserted to break a construct; never survives into what the user sees or copies. */
export const MARKER = '';

/**
 * True when an image or embed destination stays inside the app: a plain relative path. Anything
 * with a scheme, a protocol-relative start, a backslash (browsers read `/\host` as `//host`) or an
 * entity (which Markdown would decode into any of those) does not count.
 */
export function isInternalDestination(destination: string): boolean {
  // Browsers drop tabs and line breaks inside an address and trim spaces around it.
  const compact = destination.replace(/[\s\u0000- ]+/g, '');
  return compact !== '' && !/[:&\\]/.test(compact) && !compact.startsWith('//');
}

/** `![alt](path)` in its plainest form: no nested brackets, no title, one token as the destination. */
const SIMPLE_IMAGE = /^!\[[^\[\]\n]*\]\(([^()\s<>]+)\)/;
/** `![[target…` up to the alias, the heading or the end. */
const EMBED = /^!\[\[([^\]|#\n]*)/;
/** MathJax commands that attach an address or free CSS to the output (`\style{background:url(…)}`). */
const MATH_COMMANDS = /\\(?=(?:style|href|class|cssId|data|require|includegraphics)\b)/g;
/** A line that opens a fenced block, wherever it sits (in a list, in a quote), with its info string. */
const FENCE_WITH_INFO = /^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*)(`{3,}|~{3,})[ \t]*([^\s`]+)(.*)$/;

/**
 * The answer as Markdown that cannot make the browser contact another site, or start a code-block
 * processor, by being rendered. Render the result, then call {@link stripMarkers} on the output.
 *
 * @param processorLanguages Languages for which a code-block processor is registered (diagrams,
 *   queries). Blocks in those languages are shown as plain code instead of being processed.
 */
export function safeMarkdown(markdown: string, processorLanguages: readonly string[] = []): string {
  const processors = new Set(processorLanguages.map((language) => language.toLowerCase()));
  let text = markdown.split(MARKER).join('');

  // The language of a fenced block decides whether a processor gets it. Take it away from every
  // line that could open such a block; an info string with an entity or an escape could spell any
  // language once the parser has decoded it, so that goes too.
  if (processors.size > 0) {
    text = text
      .split('\n')
      .map((line) => {
        const opening = FENCE_WITH_INFO.exec(line);
        if (!opening) return line;
        const language = (opening[3] ?? '').toLowerCase();
        return processors.has(language) || /[&\\]/.test(language) ? `${opening[1]}${opening[2]}` : line;
      })
      .join('\n');
  }

  // Raw HTML could carry `<img>`, `<video>`, `<iframe>` or a style with a URL. With the marker after
  // `<` it is no tag any more. Autolinks (`<https://…>`) are Markdown, not HTML, and stay.
  text = text.replace(/<(?=[a-zA-Z/!?])(?!(?:https?:\/\/|mailto:)[^\s<>]*>)/g, `<${MARKER}`);

  // Images: `![` stays only where it certainly shows something from the vault, a plain inline image
  // with a relative path or an embed of a note or attachment. Everywhere else the marker goes
  // between `!` and `[`, which leaves an ordinary link (or plain text) behind.
  text = text.replace(/!\[/g, (mark, offset: number, whole: string) => {
    const rest = whole.slice(offset, offset + 2000);
    const embed = EMBED.exec(rest);
    if (embed) return isInternalDestination(embed[1] ?? '') ? mark : `!${MARKER}[`;
    const image = SIMPLE_IMAGE.exec(rest);
    return image && isInternalDestination(image[1] ?? '') ? mark : `!${MARKER}[`;
  });

  return text.replace(MATH_COMMANDS, `\\${MARKER}`);
}

const CLEANED_ATTRIBUTES = ['href', 'data-href', 'title', 'alt', 'aria-label'];
const ENCODED_MARKER = encodeURIComponent(MARKER);

/**
 * Takes the markers out of rendered output: by now they are inert characters in text nodes (and in
 * a few descriptive attributes), so what is shown and what is copied is what the model wrote.
 */
export function stripMarkers(root: HTMLElement): void {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const dirty: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node.nodeValue ?? '').includes(MARKER)) dirty.push(node as Text);
  }
  for (const node of dirty) node.nodeValue = (node.nodeValue ?? '').split(MARKER).join('');
  for (const el of Array.from(root.querySelectorAll('*'))) {
    for (const name of CLEANED_ATTRIBUTES) {
      const value = el.getAttribute(name);
      if (!value) continue;
      // In an address the renderer has percent-encoded it.
      const cleaned = value.split(MARKER).join('').split(ENCODED_MARKER).join('');
      if (cleaned !== value) el.setAttribute(name, cleaned);
    }
  }
}
