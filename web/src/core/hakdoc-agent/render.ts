// The renderer for what a model writes. `MarkdownRenderer.render` runs every post-processor in the
// registry, and plugins register theirs there: code-block processors (a diagram drawn by a remote
// server) and generic ones (inline queries that run code) alike. A note with hidden instructions
// could have the model write text for any of them. Which text a processor would take is decided by
// the parser, so rewriting the source never matches it reliably; instead an answer goes through the
// same parser and sanitiser and then only through the app's own processors, never the registry.
import { parseLinktext } from '@obsidian';
import type { App, Component } from 'obsidian';
import { createStandaloneContext, setRenderHooks } from '@obsidian/markdown/context';
import { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, loadEmbeds, VIDEO_EXTENSIONS } from '@obsidian/markdown/embeds';
import { lineBreaksOption, parseNote, sanitizeSection, settleAll } from '@obsidian/markdown/pipeline';
import { builtinPostProcessors } from '@obsidian/markdown/post-processors';
import { isSafeMath } from './safe-math';

const MEDIA_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS]);

/**
 * An embedded note would be rendered whole, as a note: its remote images and plugin blocks
 * included, none of it checked like the answer. So only pictures, sounds and videos of the vault
 * stay embeds; any other embed becomes a link to what it names.
 */
function linkNonMediaEmbeds(app: App, el: HTMLElement): void {
  for (const span of Array.from(el.querySelectorAll<HTMLElement>('.internal-embed:not(.is-loaded)'))) {
    const src = span.getAttribute('src') ?? '';
    const file = app.metadataCache.getFirstLinkpathDest(parseLinktext(src).path, '');
    if (file && MEDIA_EXTENSIONS.has(file.extension.toLowerCase())) continue;
    const text = span.textContent?.trim() || span.getAttribute('alt') || src;
    span.replaceWith(createEl('a', { cls: 'internal-link', text, attr: { href: src, 'data-href': src } }));
  }
}

/**
 * Renders `markdown` (an answer, after `safeMarkdown`) into `el`, like `MarkdownRenderer.render`
 * but with the built-in post-processors only, without drawing diagrams (the diagram library puts
 * HTML labels, images from anywhere included, on the page), typesetting only plain maths, and
 * embedding only media files of the vault.
 */
export function renderAnswer(app: App, markdown: string, el: HTMLElement, component: Component): Promise<void> {
  try {
    const { sections, frontmatter } = parseNote(markdown, { lineBreaks: lineBreaksOption(app), dataLine: false });
    for (const section of sections) {
      if (section.html.trim() === '') continue;
      el.appendChild(sanitizeSection(section.html));
    }
    // The class is what the diagram processor looks for; without it the block is plain code.
    for (const code of Array.from(el.querySelectorAll('code.language-mermaid'))) code.classList.remove('language-mermaid');
    // Maths that could put a style or an address on the page is shown as written (safe-math.ts).
    // Checked on the element's text, which is exactly what the maths processor would typeset.
    for (const math of Array.from(el.querySelectorAll<HTMLElement>('.math:not(.is-loaded)'))) {
      const source = math.textContent ?? '';
      if (!isSafeMath(source)) math.replaceWith(math.classList.contains('math-block') ? `$$${source}$$` : `$${source}$`);
    }
    linkNonMediaEmbeds(app, el);

    const ctx = createStandaloneContext({ el, sourcePath: '', frontmatter, component });
    setRenderHooks(ctx, { app, component, isView: false, depth: 0, ancestors: [] });
    for (const processor of builtinPostProcessors()) {
      try {
        const result = processor(el, ctx) as unknown;
        if (result && typeof (result as Promise<unknown>).then === 'function') ctx.promises.push(result as Promise<unknown>);
      } catch (error) {
        console.error(error);
      }
    }
    ctx.promises.push(
      ...loadEmbeds(el, {
        app,
        component,
        sourcePath: '',
        depth: 0,
        ancestors: [],
        displayMode: true,
        // Only media embeds are left, and none of them renders Markdown.
        render: () => Promise.resolve(),
      }),
    );
    return settleAll(ctx.promises);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}
