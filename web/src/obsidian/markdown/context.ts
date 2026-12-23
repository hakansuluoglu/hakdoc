import type * as O from 'obsidian';
import type * as I from '../internal';

/**
 * What the built-in processors need beyond the observed keys of the context object. The context
 * itself stays a plain object with exactly the observed keys (design/compat/markdown.md §5.2), so
 * this travels beside it instead of on it.
 */
export interface RenderHooks {
  /** `null` for the deprecated `renderMarkdown`, which has no app. */
  app: O.App | null;
  /** The component render children and embeds are added to. */
  component: O.Component | null;
  /** `true` for a reading view, `false` for `MarkdownRenderer.render`. */
  isView: boolean;
  /** Nesting level of note embeds above this render (0 for a note opened directly). */
  depth: number;
  /** Notes being rendered above this one, to stop a note that embeds itself. */
  ancestors: readonly string[];
  /** Reading view only: rewrites the content lines of the code block that `el` replaced. */
  replaceCode?(el: HTMLElement, dataLine: number | null, source: string, text: string): void;
}

const hooksByContext = new WeakMap<object, RenderHooks>();

export function setRenderHooks(ctx: O.MarkdownPostProcessorContext, hooks: RenderHooks): void {
  hooksByContext.set(ctx, hooks);
}

/** `undefined` for a context a plugin built by hand. */
export function getRenderHooks(ctx: O.MarkdownPostProcessorContext): RenderHooks | undefined {
  return hooksByContext.get(ctx);
}

/** Sixteen hex digits: the id of one rendering (`ctx.docId`). */
export function createDocId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Per-render state for `MarkdownRenderer.render`: no sections, nothing to replace. */
export function createStandaloneContext(options: {
  el: HTMLElement;
  sourcePath: string;
  frontmatter: unknown;
  component: O.Component | null;
}): I.MarkdownPostProcessorContextInternal {
  const { el, component } = options;
  return {
    docId: createDocId(),
    sourcePath: options.sourcePath,
    frontmatter: options.frontmatter,
    promises: [],
    addChild(child: O.MarkdownRenderChild): void {
      component?.addChild(child);
    },
    getSectionInfo(): O.MarkdownSectionInformation | null {
      return null;
    },
    replace(): void {},
    containerEl: el,
    el,
    displayMode: true,
  };
}
