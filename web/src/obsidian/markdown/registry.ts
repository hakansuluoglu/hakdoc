import type * as O from 'obsidian';
import type * as I from '../internal';
import { getRenderHooks } from './context';
import { registerLinkDomEvents, type LinkDomEventsInfo } from './link-events';

type PostProcessorContext = I.MarkdownPostProcessorContextInternal;

/**
 * The one global post-processor registry (design/compat/plugin-loader.md §5.3, markdown.md §5.1).
 * Never instantiated: plugins reach the statics through the exported class, and
 * `Plugin.registerMarkdownPostProcessor` goes through them. The statics trigger no event; the
 * workspace event `post-processor-change` is the plugin host's to fire.
 */
export class MarkdownPreviewRenderer implements O.MarkdownPreviewRenderer {
  /** Stably sorted ascending by `sortOrder || 0`. */
  static postProcessors: O.MarkdownPostProcessor[] = [];
  /** Language → handler. */
  static codeBlockPostProcessors: Record<string, I.CodeBlockHandler> = {};
  /** Observed by name only; nothing is recycled here. */
  static recyclers: unknown[] = [];

  static registerPostProcessor(postProcessor: O.MarkdownPostProcessor, sortOrder?: number): void {
    // Assigned even when undefined, as observed: a function registered twice takes the last order.
    postProcessor.sortOrder = sortOrder;
    const list = MarkdownPreviewRenderer.postProcessors;
    list.push(postProcessor);
    // Array.prototype.sort is stable, so equal orders keep registration order.
    list.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  }

  static unregisterPostProcessor(postProcessor: O.MarkdownPostProcessor): void {
    const list = MarkdownPreviewRenderer.postProcessors;
    const index = list.indexOf(postProcessor);
    if (index !== -1) list.splice(index, 1);
  }

  static registerCodeBlockPostProcessor(language: string, handler: I.CodeBlockHandler): void {
    if (Object.hasOwn(MarkdownPreviewRenderer.codeBlockPostProcessors, language)) {
      throw new Error(`Code block postprocessor for language ${language} is already registered`);
    }
    MarkdownPreviewRenderer.codeBlockPostProcessors[language] = handler;
  }

  static unregisterCodeBlockPostProcessor(language: string): void {
    delete MarkdownPreviewRenderer.codeBlockPostProcessors[language];
  }

  static createCodeBlockPostProcessor(
    language: string,
    handler: (source: string, el: HTMLElement, ctx: O.MarkdownPostProcessorContext) => Promise<any> | void,
  ): (el: HTMLElement, ctx: O.MarkdownPostProcessorContext) => void {
    const className = `language-${language}`;
    return (el: HTMLElement, publicCtx: O.MarkdownPostProcessorContext): void => {
      const ctx = publicCtx as PostProcessorContext;
      for (const code of Array.from(el.querySelectorAll('code'))) {
        if (!code.classList.contains(className)) continue;
        const pre = code.parentElement;
        if (!pre || pre.nodeName !== 'PRE') continue;

        const text = code.textContent ?? '';
        const source = text.endsWith('\n') ? text.slice(0, -1) : text;
        const dataLine = code.hasAttribute('data-line') ? Number(code.getAttribute('data-line')) : null;
        const block = createDiv({ cls: `block-language-${language}` });
        pre.replaceWith(block);

        // One context object for the whole call, as observed; `replaceCode` is re-pointed per block.
        ctx.replaceCode = (replacement: string): void => {
          getRenderHooks(ctx)?.replaceCode?.(block, dataLine, source, String(replacement));
        };
        try {
          const result = handler(source, block, ctx) as unknown;
          if (result) ctx.promises?.push(result as Promise<unknown>);
        } catch (error) {
          // One broken block must not take the other blocks of the section with it.
          console.error(error);
        }
      }
    };
  }

  /** Observed by name only. */
  static registerRecycler(recycler: unknown): void {
    MarkdownPreviewRenderer.recyclers.push(recycler);
  }

  /** Observed by name only. */
  static unregisterRecycler(recycler: unknown): void {
    const index = MarkdownPreviewRenderer.recyclers.indexOf(recycler);
    if (index !== -1) MarkdownPreviewRenderer.recyclers.splice(index, 1);
  }

  /**
   * Observed by name only. Ours: installs the delegated link behaviour of rendered Markdown
   * (open, open in new tab, hover preview, tag search) on `el`; the second argument says which app
   * and source path the links belong to. Returns nothing; the handlers live as long as `el`,
   * or until `info.component` unloads when one is given.
   */
  static registerDomEvents(el: HTMLElement, ...args: unknown[]): void {
    const info = args[0] as LinkDomEventsInfo | undefined;
    if (!info || typeof info !== 'object' || !info.app) return;
    registerLinkDomEvents(el, info);
  }

  /** Observed by name only. Ours: whether `el` is part of rendered Markdown. */
  static belongsToMe(...args: unknown[]): boolean {
    const el = args[0];
    return el instanceof Element && el.closest('.markdown-rendered, .markdown-preview-view') !== null;
  }
}
