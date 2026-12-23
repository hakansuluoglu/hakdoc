// The steps a reading view and `MarkdownRenderer.render` share (design/compat/markdown.md §3):
// parse → section HTML strings → sanitise → post-processors → embeds.
import type * as O from 'obsidian';
import type * as I from '../internal';
import { parseMarkdown } from '@shared/markdown/parse.ts';
import { parseYaml } from '@shared/markdown/yaml.ts';
import type { MarkdownTree } from '@shared/markdown/types.ts';
import { asInternal } from '../internal';
import { sanitizeHTMLToDom } from '../base/html';
import { MarkdownPreviewRenderer } from './registry';
import { serializeSections, type SectionHtml, type SerializeOptions } from './to-html';

export interface ParsedNote {
  tree: MarkdownTree;
  sections: SectionHtml[];
  /** The frontmatter mapping, or `null` when there is none or it is not a mapping. */
  frontmatter: Record<string, unknown> | null;
}

function frontmatterOf(tree: MarkdownTree): Record<string, unknown> | null {
  const first = tree.children[0];
  if (!first || first.type !== 'yaml') return null;
  try {
    const value: unknown = parseYaml(first.value);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseNote(markdown: string, options: SerializeOptions): ParsedNote {
  const tree = parseMarkdown(markdown);
  return { tree, sections: serializeSections(tree, markdown, options), frontmatter: frontmatterOf(tree) };
}

/** `!strictLineBreaks` of the vault config; `true` (the default) when there is no app to ask. */
export function lineBreaksOption(app: O.App | null): boolean {
  if (!app) return true;
  try {
    const vault = asInternal(app).vault;
    return typeof vault?.getConfig === 'function' ? !vault.getConfig('strictLineBreaks') : true;
  } catch {
    return true;
  }
}

/**
 * The one gate between note text and the DOM: every section string passes through here.
 *
 * On top of the sanitiser's rules: an anchor that brought its own `rel` keeps it (as observed), but
 * always with `noopener`, because every anchor opens a new browsing context and a note must not be
 * able to hand the page it links to a reference to this window.
 */
export function sanitizeSection(html: string): DocumentFragment {
  const fragment = sanitizeHTMLToDom(html);
  for (const anchor of Array.from(fragment.querySelectorAll('a[rel]'))) {
    const rel = (anchor.getAttribute('rel') ?? '').split(/\s+/).filter((token) => token !== '' && token.toLowerCase() !== 'opener');
    if (!rel.some((token) => token.toLowerCase() === 'noopener')) rel.push('noopener');
    anchor.setAttribute('rel', rel.join(' '));
  }
  return fragment;
}

/**
 * Calls every registered post-processor once with `el`, in registry order. A processor that throws
 * is reported and skipped; a returned promise joins `ctx.promises`.
 */
export function runPostProcessors(el: HTMLElement, ctx: I.MarkdownPostProcessorContextInternal): void {
  // A copy: a processor may register or unregister processors while it runs.
  for (const processor of MarkdownPreviewRenderer.postProcessors.slice()) {
    try {
      const result = processor(el, ctx) as unknown;
      if (result && typeof (result as Promise<unknown>).then === 'function') ctx.promises.push(result as Promise<unknown>);
    } catch (error) {
      console.error(error);
    }
  }
}

/** Resolves when every promise in `list` has settled, including ones added while waiting. */
export async function settleAll(list: Array<Promise<unknown>>): Promise<void> {
  let seen = 0;
  while (seen < list.length) {
    const batch = list.slice(seen);
    seen = list.length;
    await Promise.allSettled(batch);
  }
}
