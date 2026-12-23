// Seams owned by markdown/: the post-processor registry, the post-processor context, the embed
// registry and the reading view's constructor contract.
// Types only. Spec references: MD = design/compat/markdown.md, PL = plugin-loader.md,
// ED = editor.md, DC = dom-and-css.md, PS = plugin-surface.md.
// "LOAD PATH" marks a member that an acceptance plugin reaches before its `onload` has settled.
import type * as O from 'obsidian';
import type { MarkdownViewMode } from '../editor/internal';
import type { AppInternal, ComponentInternal } from '../internal';

// ---------------------------------------------------------------------------------------------
// Post-processors
// ---------------------------------------------------------------------------------------------

/** Handler of a code-block processor; a truthy return value is pushed to `ctx.promises` [PL §5.3, MD §5.3]. */
export type CodeBlockHandler = (
  source: string,
  el: HTMLElement,
  ctx: MarkdownPostProcessorContextInternal,
) => Promise<unknown> | void;

/**
 * The plain object every processor of one render call shares; the first five keys are the public
 * ones, plugins in the wild also read `el` and `containerEl` [MD §5.2, PL §5.3].
 */
export interface MarkdownPostProcessorContextInternal extends O.MarkdownPostProcessorContext {
  /** Returned promises are pushed here; "render complete" waits for them [MD §5.2]. */
  promises: Array<Promise<unknown>>;
  /** Reading view: the section wrapper (same as the first argument); `MarkdownRenderer.render`: the container [MD §5.2]. */
  el: HTMLElement;
  /** Reading view: the sizer element; `MarkdownRenderer.render`: the container [MD §5.2]. */
  containerEl: HTMLElement;
  /** Reading view: replaces the section's source range and saves; `MarkdownRenderer.render`: no-op. Second argument observed by arity only [MD §5.2]. */
  replace(text: string, flag?: unknown): void;
  /** Assigned per code element while a code-block processor runs; rewrites that block's content in the note [MD §5.3]. */
  replaceCode?(text: string): void;
  /** Absent in the reading view, `true` for `MarkdownRenderer.render` and Live Preview widgets [MD §5.2]. */
  displayMode?: boolean;
}

/**
 * Static members of the exported `MarkdownPreviewRenderer` class: the one global registry
 * [PL §5.3, Appendix A; MD §5.1]. The three typed ones are `registerPostProcessor`,
 * `unregisterPostProcessor`, `createCodeBlockPostProcessor`. The statics take no `app` and trigger
 * no event: the workspace event `post-processor-change` is plugin/'s to fire, from
 * `Plugin.registerMarkdownPostProcessor` / `registerMarkdownCodeBlockProcessor` and their cleanups
 * [PL §5.3]. Reading views listen to it and re-render.
 */
export interface MarkdownPostProcessorRegistry {
  /** Kept stably sorted ascending by `sortOrder || 0`: 11 built-ins at 0, plugin entries, the highlighter at 100 [MD §5.1]. */
  postProcessors: O.MarkdownPostProcessor[];
  /** Language → handler [PL §5.3]. */
  codeBlockPostProcessors: Record<string, CodeBlockHandler>;
  /** Observed by name only [PL Appendix A]. */
  recyclers: unknown[];
  /** Assigns `sortOrder` onto the function even when `undefined`, appends, re-sorts [PL §5.3]. LOAD PATH (`Plugin.registerMarkdownPostProcessor`: Dataview). */
  registerPostProcessor(postProcessor: O.MarkdownPostProcessor, sortOrder?: number): void;
  /** Removes by identity; public [PL §5.3]. */
  unregisterPostProcessor(postProcessor: O.MarkdownPostProcessor): void;
  /** Throws `Code block postprocessor for language <lang> is already registered`; `Plugin` calls it after the post processor was added [PL §5.3]. LOAD PATH (`Plugin.registerMarkdownCodeBlockProcessor`: Dataview). */
  registerCodeBlockPostProcessor(language: string, handler: CodeBlockHandler): void;
  /** Deletes the language entry [PL §5.3]. */
  unregisterCodeBlockPostProcessor(language: string): void;
  /** Replaces the `pre` of every `code.language-<lang>` with `div.block-language-<lang>` and calls the handler; `Plugin.registerMarkdownCodeBlockProcessor` creates its post processor with it and returns that function [PL §5.3, MD §5.3]. LOAD PATH (`Plugin.registerMarkdownCodeBlockProcessor`: Dataview). */
  createCodeBlockPostProcessor(language: string, handler: CodeBlockHandler): O.MarkdownPostProcessor;
  /** Observed by name only [PL Appendix A]. */
  registerRecycler(recycler: unknown): void;
  /** Observed by name only [PL Appendix A]. */
  unregisterRecycler(recycler: unknown): void;
  /** Observed by name only [PL Appendix A]. */
  registerDomEvents(el: HTMLElement, ...args: unknown[]): void;
  /** Observed by name only [PL Appendix A]. */
  belongsToMe(...args: unknown[]): boolean;
}

// ---------------------------------------------------------------------------------------------
// Embeds
// ---------------------------------------------------------------------------------------------

/** First argument of an embed creator. Kanban passes `{app, containerEl, state: {}}` [ED §3.6]. */
export interface EmbedContext {
  /** May be any `App`-shaped object [ED §3.6]. */
  app: O.App;
  /** Element the embed renders into [ED §3.6]. */
  containerEl: HTMLElement;
  /** Truthy: return a display-only embed without an editor [ED §3.6]. */
  displayMode?: boolean;
  /** View state for the embed; `mode: 'source'` makes a markdown embed start in its editor [ED §3.6]. */
  state?: Record<string, unknown>;
  /** Our addition, not observed: path of the note that contains the embed [ED §3.6]. */
  sourcePath?: string;
  /** Our addition, not observed: nesting level of the embed, so creators can stop a recursive chain [ED §3.6]. */
  depth?: number;
}

/**
 * A created embed: a `Component` that fetches and renders in `onload`. The caller loads it (directly
 * or through `addChild`); `load()` returns a promise when `onload` did [PL §5.1], and
 * `MarkdownRenderer.render` waits for that promise [MD §5.4]. The `md` creator returns editor/'s
 * `MarkdownEmbed`.
 */
export type EmbedComponent = ComponentInternal;

/** `(context, file, subpath) => component` [PL §6.7]. Kanban calls the `md` one with `(ctx, null, "")`. */
export type EmbedCreator = (context: EmbedContext, file: O.TFile | null, subpath: string) => EmbedComponent;

/** `app.embedRegistry` [PL §6.7]. LOAD PATH (Kanban reads `embedByExtension.md` in `onload`). */
export interface EmbedRegistry {
  /** Extension without dot → creator [PL §6.7]. LOAD PATH (Kanban calls `embedByExtension.md(…)` in `onload`). */
  embedByExtension: Record<string, EmbedCreator>;
  /** Throws on a duplicate extension [PL §6.7]. */
  registerExtension(extension: string, creator: EmbedCreator): void;
  /** Same creator for several extensions [PL §6.7]. */
  registerExtensions(extensions: string[], creator: EmbedCreator): void;
  /** Deletes one extension [PL §6.7]. */
  unregisterExtension(extension: string): void;
  /** Deletes several extensions [PL §6.7]. */
  unregisterExtensions(extensions: string[]): void;
  /** Whether an extension has a creator [PL §6.7]. */
  isExtensionRegistered(extension: string): boolean;
  /** Takes a file, returns the creator for its extension or `null` [PL §6.7]. */
  getEmbedCreator(file: O.TFile): EmbedCreator | null;
}

/** `new EmbedRegistry()`; starts empty. */
export type EmbedRegistryConstructor = new () => EmbedRegistry;

// ---------------------------------------------------------------------------------------------
// Reading view
// ---------------------------------------------------------------------------------------------

/**
 * What the reading view needs from the `MarkdownView` (or other owner) that creates it. The typings
 * give `MarkdownPreviewView` only the inherited `(containerEl)` constructor, which no plugin calls;
 * ours takes the owner, like the typed `MarkdownEditView(view)`.
 */
export interface MarkdownPreviewOwner extends O.HoverParent {
  /** The app the view belongs to [MD §5.2]. */
  app: O.App;
  /** The note being shown; `ctx.sourcePath` comes from it [MD §5.2]. */
  readonly file: O.TFile | null;
  /** Parent for the mode's root element (`view.contentEl`) [MD §5.2]. */
  contentEl: HTMLElement;
  /** Called when the reading view scrolls; a `MarkdownView` answers by triggering `markdown-scroll` [ED §3.4]. */
  onMarkdownScroll?(): void;
  /** Called when the reading view itself changed the text (task checkbox, `ctx.replace`, `ctx.replaceCode`); the owner stores it and saves. Our contract [MD §5.2]. */
  onPreviewDataChange?(data: string): void;
}

/** The reading-view object: class chain `MarkdownPreviewView` > `MarkdownRenderer` > `MarkdownRenderChild` > `Component` [MD §5.2]. */
export interface MarkdownPreviewViewInternal extends O.MarkdownPreviewView, MarkdownViewMode {
  /** Always `"preview"` [ED §3.1]. */
  type: 'preview';
  /** `.markdown-reading-view`, created under `owner.contentEl`; contains `.markdown-preview-view.markdown-rendered` [DC §5]. */
  containerEl: HTMLElement;
  /** 16 hex digits, constant for the instance; `ctx.docId` of every processor call of this view [MD §5.2]. */
  docId: string;
  /** The prepended level-0 section `div.mod-header.mod-ui`, created empty; the owner puts the inline title and the properties editor into it. Our contract [MD §3, DC §5]. */
  headerEl: HTMLElement;
  /** The appended level-0 section `div.mod-footer.mod-ui`, created empty; in-document backlinks go here. Our contract [MD §3, DC §5]. */
  footerEl: HTMLElement;
  /** Drops every section and unloads all render children [MD §5.2]. */
  clear(): void;
}

/**
 * `new MarkdownPreviewView(owner)`. `MarkdownView` (editor/) constructs it from the existing module
 * `markdown/preview-view.ts`; until the two branches meet, the import needs a cast to this type.
 */
export type MarkdownPreviewViewConstructor = new (owner: MarkdownPreviewOwner) => MarkdownPreviewViewInternal;

/**
 * markdown/'s built-in registrar (see `BuiltinRegistrar` in ../internal): the twelve built-in post
 * processors in the order of MD §5.1 (they are registered when `markdown/renderer` is evaluated; the
 * registrar only makes sure of it), and embed creators for the image, audio, video and pdf
 * extensions of PL §6.7. The `md` creator belongs to editor/.
 *
 * It also installs one delegated click / auxclick / mouseover / dragstart handler on `document.body`:
 * the fallback link behaviour for Markdown rendered outside a reading view (a plugin pane, a modal,
 * a Live Preview widget). It acts only on `a.internal-link`, `a.tag`, `obsidian://` anchors and bare
 * `#fragment` anchors, resolves against the active file, and leaves alone any event that is already
 * `defaultPrevented` or was stopped by a handler nearer the link.
 */
export type MarkdownBuiltins = (app: AppInternal) => void;
