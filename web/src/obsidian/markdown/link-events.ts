// Delegated behaviour of links in rendered Markdown (design/compat/markdown.md §4.4, §4.5): opening
// internal links (new tab or split with the modifier keys), the page-preview hover event, tag
// search, link dragging and `obsidian://` links. One set of listeners per container, so it works
// for sections that are attached later.
import type * as O from 'obsidian';
import { anyPhase, asInternal } from '../internal';
import { Keymap } from '../base/keymap';

export interface LinkDomEventsInfo {
  app: O.App;
  /** The note the links are relative to; a function when it can change (a view that shows other files). */
  sourcePath: string | (() => string);
  /** Receives the hover popover. Without one no `hover-link` event is triggered. */
  hoverParent?: O.HoverParent;
  /** Hover source id as registered with the workspace; `preview` by default. */
  source?: string;
  /** When given, the listeners are removed as it unloads. */
  component?: O.Component;
}

function closestLink(target: EventTarget | null, container: HTMLElement): HTMLAnchorElement | null {
  if (!(target instanceof Element)) return null;
  const link = target.closest('a');
  return link && container.contains(link) ? (link as HTMLAnchorElement) : null;
}

/** The link text of an internal link: `data-href`, which the sanitiser never rewrites. */
function linktextOf(link: Element): string {
  return link.getAttribute('data-href') ?? link.getAttribute('href') ?? '';
}

function openTag(app: O.App, tag: string): void {
  try {
    const search = asInternal(app).internalPlugins?.getEnabledPluginById('global-search') as
      | { openGlobalSearch?(query: string): void }
      | null
      | undefined;
    search?.openGlobalSearch?.(`tag:${tag}`);
  } catch (error) {
    console.error(error);
  }
}

/** `obsidian://action?key=value` → `{ action, key: value }`; `null` for anything else. */
export function parseAppUrl(href: string): O.ObsidianProtocolData | null {
  const match = /^obsidian:\/\/([^/?#]*)\/?(?:\?([^#]*))?/i.exec(href);
  if (!match) return null;
  const params: O.ObsidianProtocolData = { action: decodeURIComponent(match[1] ?? '') };
  for (const [key, value] of new URLSearchParams(match[2] ?? '')) {
    if (key !== 'action') params[key] = value;
  }
  return params;
}

/**
 * Installs the link behaviour on `container`. Elements inside a nested note embed with its own
 * handlers are still handled here only once: the first handler stops the event.
 */
export function registerLinkDomEvents(container: HTMLElement, info: LinkDomEventsInfo): void {
  const { app } = info;
  const sourcePath = (): string => (typeof info.sourcePath === 'function' ? info.sourcePath() : info.sourcePath);

  const activate = (event: MouseEvent): void => {
    // Only primary and middle button; the context menu is not an activation.
    if (event.button !== 0 && event.button !== 1) return;
    const link = closestLink(event.target, container);
    if (!link || event.defaultPrevented) return;

    if (link.classList.contains('internal-link')) {
      // An app without a workspace (yet) has nowhere to open a note.
      if (typeof app.workspace?.openLinkText !== 'function') return;
      event.preventDefault();
      event.stopPropagation();
      void app.workspace.openLinkText(linktextOf(link), sourcePath(), Keymap.isModEvent(event));
      return;
    }
    if (link.classList.contains('tag')) {
      event.preventDefault();
      event.stopPropagation();
      openTag(app, link.getAttribute('href') ?? link.textContent ?? '');
      return;
    }
    if (link.classList.contains('footnote-link')) {
      // Footnotes are the reading view's to scroll to; elsewhere the anchor does nothing useful.
      event.preventDefault();
      return;
    }

    // Everything else acts on the `href` that survived sanitising, and on nothing else.
    const href = link.getAttribute('href');
    if (!href) {
      event.preventDefault();
      return;
    }
    const appUrl = parseAppUrl(href);
    if (appUrl) {
      event.preventDefault();
      event.stopPropagation();
      try {
        anyPhase(app.workspace).protocolHandler?.dispatch(appUrl);
      } catch (error) {
        console.error(error);
      }
      return;
    }
    if (href.startsWith('#')) {
      // A bare fragment would reload the app in a new tab.
      event.preventDefault();
      return;
    }
    // An external link: the browser opens it in a new browsing context that cannot reach us.
    link.setAttribute('target', '_blank');
    const rel = new Set((link.getAttribute('rel') ?? '').split(/\s+/).filter(Boolean));
    rel.add('noopener');
    link.setAttribute('rel', Array.from(rel).join(' '));
  };

  const hover = (event: MouseEvent): void => {
    if (!info.hoverParent) return;
    const link = closestLink(event.target, container);
    if (!link || !link.classList.contains('internal-link')) return;
    // Once per entry into the link, not for every element crossed inside it.
    if (event.relatedTarget instanceof Node && link.contains(event.relatedTarget)) return;
    app.workspace?.trigger('hover-link', {
      event,
      source: info.source ?? 'preview',
      hoverParent: info.hoverParent,
      targetEl: link,
      linktext: linktextOf(link),
      sourcePath: sourcePath(),
    });
  };

  const drag = (event: DragEvent): void => {
    const link = closestLink(event.target, container);
    if (!link || !link.classList.contains('internal-link')) return;
    try {
      const manager = asInternal(app).dragManager;
      if (!manager) return;
      manager.onDragStart(event, manager.dragLink(event, linktextOf(link)));
    } catch (error) {
      console.error(error);
    }
  };

  container.addEventListener('click', activate);
  // A middle click does not produce `click`.
  container.addEventListener('auxclick', activate);
  container.addEventListener('mouseover', hover);
  container.addEventListener('dragstart', drag);
  info.component?.register(() => {
    container.removeEventListener('click', activate);
    container.removeEventListener('auxclick', activate);
    container.removeEventListener('mouseover', hover);
    container.removeEventListener('dragstart', drag);
  });
}

const fallbackInstalled = new WeakSet<object>();

/**
 * The same behaviour for the whole document, as a last resort: Markdown rendered into a plugin's
 * own element (a side pane, a modal, a Live Preview widget) has anchors and no handlers, and in a
 * browser an unhandled internal link would navigate to an address that does not exist. Containers
 * with handlers of their own stop the event before it gets here; a click a plugin already
 * prevented is left alone. Links resolve against the active file. Installed once per app.
 */
export function registerGlobalLinkFallback(app: O.App, root: HTMLElement = document.body): void {
  if (fallbackInstalled.has(app)) return;
  fallbackInstalled.add(app);
  registerLinkDomEvents(root, {
    app,
    sourcePath: () => {
      try {
        return app.workspace.getActiveFile()?.path ?? '';
      } catch {
        return '';
      }
    },
  });
}
