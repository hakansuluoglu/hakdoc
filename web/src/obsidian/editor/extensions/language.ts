// The three stream languages over the `hypermd` mode (design/compat/editor.md §5.3), rebuilt when a
// legacy language mode arrives so that fenced code is highlighted with it.
import { getLegacyCodeMirror, onLegacyModeLoaded } from '../cm5-global';
import { StreamLanguage } from '../cm/stream-language';

export type LanguageVariant = 'full' | 'no-frontmatter' | 'inline';

const OPTIONS: Record<LanguageVariant, Record<string, unknown>> = {
  full: {},
  'no-frontmatter': { front_matter: false },
  inline: {
    front_matter: false,
    table: false,
    fencedCodeBlockHighlighting: false,
    taskLists: false,
    headers: false,
    blockquotes: false,
    indentedCode: false,
    lists: false,
    hr: false,
    blockId: false,
  },
};

let generation = 0;
const cache = new Map<string, StreamLanguage<unknown>>();
let watching = false;
const listeners = new Set<() => void>();

function watch(): void {
  if (watching) return;
  watching = true;
  onLegacyModeLoaded(() => {
    // New language objects: every cached syntax tree was built without the new mode.
    generation++;
    cache.clear();
    for (const listener of [...listeners]) listener();
  });
}

/** The Markdown language of a variant; the same object until a legacy mode is loaded. */
export function markdownLanguage(variant: LanguageVariant = 'full'): StreamLanguage<unknown> {
  watch();
  const key = `${variant}:${generation}`;
  let lang = cache.get(key);
  if (!lang) {
    const CM = getLegacyCodeMirror();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    lang = StreamLanguage.define(CM.getMode({}, { name: 'hypermd', ...OPTIONS[variant] }) as any) as StreamLanguage<unknown>;
    cache.set(key, lang);
  }
  return lang;
}

/** Calls back when `markdownLanguage` starts returning new objects. Returns the remover. */
export function onLanguageReset(listener: () => void): () => void {
  watch();
  listeners.add(listener);
  return () => listeners.delete(listener);
}
