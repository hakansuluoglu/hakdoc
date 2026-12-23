// What a plugin's `require` resolves (plugin-loader §3.3): the host's own module instances for
// `obsidian`, the `@codemirror/*` and `@lezer/*` packages and their deprecated aliases, and
// `undefined` — never an exception — for everything else.

import * as obsidianNamespace from '../index';

/** Deprecated package ids and the module that took them over. */
const LEGACY_ALIASES: Record<string, string> = {
  '@codemirror/closebrackets': '@codemirror/autocomplete',
  '@codemirror/comment': '@codemirror/commands',
  '@codemirror/history': '@codemirror/commands',
  '@codemirror/fold': '@codemirror/language',
  '@codemirror/highlight': '@codemirror/language',
  '@codemirror/matchbrackets': '@codemirror/language',
  '@codemirror/stream-parser': '@codemirror/language',
  '@codemirror/gutter': '@codemirror/view',
  '@codemirror/panel': '@codemirror/view',
  '@codemirror/rectangular-selection': '@codemirror/view',
  '@codemirror/tooltip': '@codemirror/view',
  '@codemirror/rangeset': '@codemirror/state',
};

const hasOwn = Object.prototype.hasOwnProperty;

// Null-prototype tables and own-property tests: `require('constructor')` must fall through to
// "unknown id" like any other.
const modules: Record<string, unknown> = Object.create(null);

let obsidianModule: Record<string, unknown> | null = null;

/**
 * Makes modules requirable by plugins. The composition module calls it once with the editor's
 * CodeMirror and Lezer instances: the very objects the editor is built from, because two copies
 * would break every editor extension. `obsidian` itself needs no registration.
 */
export function registerPluginModules(map: Record<string, unknown>): void {
  for (const [id, value] of Object.entries(map)) modules[id] = id === '@codemirror/view' ? withPluginField(value) : value;
  addPrecAliases(modules['@codemirror/state']);
  // The old `text` package was folded into `state`: both ids must yield the same object.
  if (hasOwn.call(modules, '@codemirror/state')) modules['@codemirror/text'] = modules['@codemirror/state'];
}

/**
 * `PluginField` left CodeMirror long ago; the reference keeps a stub on the view module so plugins
 * written for the old API still load (plugin-loader §3.3). A module namespace cannot take a new
 * property, so such a module is handed out as a plain object with the same export values plus the
 * stub; a plain object the editor owner built gets the stub in place.
 */
function withPluginField(view: unknown): unknown {
  if (!view || typeof view !== 'object' || 'PluginField' in view) return view;
  const define = (): { from: () => never[]; extension: never[] } => ({ from: () => [], extension: [] });
  const stub = { define, decorations: define(), atomicRanges: define(), scrollMargins: define() };
  if (Object.isExtensible(view)) {
    (view as Record<string, unknown>).PluginField = stub;
    return view;
  }
  return { ...(view as Record<string, unknown>), PluginField: stub };
}

/** The three precedence names of the old API, as aliases of their successors (plugin-loader §3.3). */
function addPrecAliases(state: unknown): void {
  const prec = (state as { Prec?: Record<string, unknown> } | undefined)?.Prec;
  if (!prec || typeof prec !== 'object' || !Object.isExtensible(prec)) return;
  prec.override ??= prec.highest;
  prec.extend ??= prec.high;
  prec.fallback ??= prec.lowest;
}

/** Forgets every registered module (tests). */
export function clearPluginModules(): void {
  for (const id of Object.keys(modules)) delete modules[id];
}

/**
 * The `obsidian` module object handed to plugins: one plain object with own enumerable properties
 * and no `default` key. Templater rebuilds the module from `Object.getOwnPropertyNames`, and
 * Calendar treats a module with a `default` key as an ES module wrapper (plugin-surface §4.1).
 * Built on first use, because `index.ts` itself imports the files of this folder.
 */
export function getObsidianModule(): Record<string, unknown> {
  if (obsidianModule) return obsidianModule;
  const plain: Record<string, unknown> = {};
  for (const name of Object.keys(obsidianNamespace)) {
    if (name === 'default') continue;
    plain[name] = (obsidianNamespace as Record<string, unknown>)[name];
  }
  obsidianModule = plain;
  return plain;
}

/** Ids a plugin can require, for diagnostics. */
export function listPluginModules(): string[] {
  return ['obsidian', ...Object.keys(modules)];
}

/** Builds the `require` function handed to one plugin. */
export function createPluginRequire(pluginId: string): (id: string) => unknown {
  return function require(id: string): unknown {
    if (id === 'obsidian') return getObsidianModule();
    if (typeof id !== 'string') return undefined;
    if (hasOwn.call(LEGACY_ALIASES, id)) {
      const target = LEGACY_ALIASES[id] as string;
      console.error(`Plugin "${pluginId}" requires the deprecated package "${id}"; it now receives "${target}".`);
      return hasOwn.call(modules, target) ? modules[target] : undefined;
    }
    if (hasOwn.call(modules, id)) return modules[id];
    // Mobile behaviour, on purpose: Copilot requires about twenty Node modules at module scope and
    // only survives because none of those calls throws.
    return undefined;
  };
}
