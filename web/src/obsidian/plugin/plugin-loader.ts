// Turns the text of a plugin's `main.js` into its plugin class (plugin-loader §3). The script is
// fetched as text and evaluated in the page, the way the reference does on its mobile hosts.
import type * as O from 'obsidian';
import { NO_SOURCEMAP_MARKER, stripSourceMap } from './registry';

// Exactly this head, with the plugin source following on the same line: line numbers in stack
// traces then equal the line numbers of main.js. No "use strict" is added; strictness is the bundle's.
const WRAPPER_HEAD = '(function anonymous(require,module,exports){';

const RESERVED_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Whether a string may be a plugin id; this is also the path-traversal guard for plugin folders. */
export function isValidPluginId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[a-zA-Z0-9._-]+$/.test(id) &&
    id !== '.' &&
    id !== '..' &&
    id !== '__proto__' &&
    !id.endsWith('.') &&
    !RESERVED_DEVICE_NAME.test(id)
  );
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || value === null || typeof value === 'string';
}

/** Structural validity of a parsed manifest (plugin-loader §2.2). `minAppVersion` and the presence of `version` are not checked. */
export function isValidManifest(data: unknown): data is O.PluginManifest {
  if (!data || typeof data !== 'object') return false;
  const manifest = data as Record<string, unknown>;
  return (
    isValidPluginId(manifest.id) &&
    typeof manifest.name === 'string' &&
    isOptionalString(manifest.version) &&
    isOptionalString(manifest.author) &&
    isOptionalString(manifest.description)
  );
}

/** The script text that is evaluated for a plugin: wrapper head, source, closing, `sourceURL` trailer. */
export function wrapPluginSource(id: string, source: string): string {
  // Files the installer wrote carry the marker and were stripped already.
  const body = source.trimEnd().endsWith(NO_SOURCEMAP_MARKER) ? source : stripSourceMap(source);
  return `${WRAPPER_HEAD}${body}\n})\n//# sourceURL=plugin:${encodeURIComponent(id)}`;
}

type WrappedPlugin = (require: (id: string) => unknown, module: { exports: unknown }, exports: unknown) => unknown;

/**
 * Evaluates a plugin's source and returns what it exports as its plugin class:
 * `module.exports.default` when truthy, `module.exports` otherwise. A syntax error and anything the
 * module throws while it runs propagate to the caller.
 */
export function evaluatePlugin(id: string, source: string, require: (id: string) => unknown): unknown {
  // Indirect eval: global scope, so the wrapper sees `window` globals (Kanban uses a bare `app`)
  // and nothing of this module. `new Function` would shift every line number by two.
  const wrapped = (0, eval)(wrapPluginSource(id, source)) as WrappedPlugin;
  const exports = {};
  const module: { exports: unknown } = { exports };
  // A plain call: in a sloppy-mode bundle `this` is the window.
  wrapped(require, module, exports);
  const exported = (module.exports || exports) as { default?: unknown };
  const pluginClass = exported.default || module.exports;
  if (!pluginClass) throw new Error(`Failed to load plugin ${id}. No exports detected.`);
  return pluginClass;
}
