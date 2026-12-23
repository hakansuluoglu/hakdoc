import type * as O from 'obsidian';
import { createStandaloneContext, setRenderHooks } from './context';
import { findEmbedTrail, loadEmbeds } from './embeds';
import { lineBreaksOption, parseNote, runPostProcessors, sanitizeSection, settleAll } from './pipeline';
import { registerBuiltinPostProcessors } from './post-processors';
import { MarkdownPreviewRenderer } from './registry';
import { MarkdownRenderChild } from './render-child';

export { MarkdownPreviewRenderer };

// The built-in processors go in when this module is evaluated: before any plugin can register, so
// that they lead their sort order, and without waiting for the app's registrars, so that
// `MarkdownRenderer.render` is complete wherever it is imported.
registerBuiltinPostProcessors();

let warnedAboutComponent = false;

/**
 * The shared body of `render` and `renderMarkdown`. Deliberately not an `async` function: the DOM
 * is appended and every post-processor has run by the time it returns (markdown.md §5.4), and only
 * the returned promise waits, for processor promises and embed loads.
 */
function renderInto(
  app: O.App | null,
  markdown: string,
  el: HTMLElement,
  sourcePath: string,
  component: O.Component | null | undefined,
): Promise<void> {
  try {
    if (!component && !warnedAboutComponent) {
      warnedAboutComponent = true;
      console.error(
        'MarkdownRenderer.render was called without a component. Pass one, so that what the rendered Markdown starts is stopped again when it goes away.',
      );
    }
    const path = String(sourcePath ?? '');
    const { sections, frontmatter } = parseNote(String(markdown ?? ''), { lineBreaks: lineBreaksOption(app), dataLine: false });
    for (const section of sections) {
      // Whitespace between blocks is not part of the output (the line break before the footnotes
      // is a section of its own in a reading view only).
      if (section.html.trim() === '') continue;
      el.appendChild(sanitizeSection(section.html));
    }

    const ctx = createStandaloneContext({ el, sourcePath: path, frontmatter, component: component ?? null });
    const trail = findEmbedTrail(el, component);
    const depth = trail?.depth ?? 0;
    const ancestors = trail?.ancestors ?? [];
    setRenderHooks(ctx, { app, component: component ?? null, isView: false, depth, ancestors });
    runPostProcessors(el, ctx);

    // Embeds come after every processor, and only when there is something to own them.
    if (app && component) {
      ctx.promises.push(
        ...loadEmbeds(el, {
          app,
          component,
          sourcePath: path,
          depth,
          ancestors,
          displayMode: true,
          render: (text, target, source, owner) => MarkdownRenderer.render(app, text, target, source, owner),
        }),
      );
    }
    return settleAll(ctx.promises);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

export abstract class MarkdownRenderer extends MarkdownRenderChild implements O.MarkdownRenderer {
  app!: O.App;
  hoverPopover!: O.HoverPopover | null;

  abstract get file(): O.TFile;

  /** @deprecated The same as `render` without an app, hence without embeds. */
  static renderMarkdown(markdown: string, el: HTMLElement, sourcePath: string, component: O.Component): Promise<void> {
    return renderInto(null, markdown, el, sourcePath, component);
  }

  static render(app: O.App, markdown: string, el: HTMLElement, sourcePath: string, component: O.Component): Promise<void> {
    return renderInto(app ?? null, markdown, el, sourcePath, component);
  }
}
