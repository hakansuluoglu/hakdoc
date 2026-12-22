// Loaded on demand by loaders.ts (never import this statically): the table of Prism's language
// components. Kept out of the entry chunk because the bundler turns the glob into one lazy import
// per language, and that table alone is tens of kilobytes.
import components from 'prismjs/components.json';

interface LanguageMeta {
  alias?: unknown;
  require?: unknown;
}

function toList(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/** language id -> loader of its component file; each file is its own small chunk */
export const files = new Map<string, () => Promise<unknown>>();
/** alias -> language id (`js` -> `javascript`, `py` -> `python`) */
export const aliases = new Map<string, string>();
/** language id -> ids that must be loaded before it */
export const requires = new Map<string, string[]>();

for (const [path, load] of Object.entries(
  import.meta.glob([
    '../../../../../node_modules/prismjs/components/prism-*.js',
    '!../../../../../node_modules/prismjs/components/prism-*.min.js',
  ]),
)) {
  const id = /prism-([^/]+)\.js$/.exec(path)?.[1];
  if (id && id !== 'core') files.set(id, load);
}

for (const [id, meta] of Object.entries(components.languages as Record<string, LanguageMeta>)) {
  if (id === 'meta') continue;
  for (const alias of toList(meta.alias)) aliases.set(alias, id);
  requires.set(id, toList(meta.require));
}
