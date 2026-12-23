import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import { clearPluginModules, createPluginRequire, getObsidianModule, registerPluginModules } from './module-registry';
import { evaluatePlugin, isValidManifest, isValidPluginId, wrapPluginSource } from './plugin-loader';

/* eslint-disable @typescript-eslint/no-explicit-any */
const probe = (): any => (globalThis as any).loaderProbe;

afterEach(() => {
  clearPluginModules();
  delete (globalThis as any).loaderProbe;
  vi.restoreAllMocks();
});

describe('the evaluation wrapper (plugin-loader §3.1, §9 item 1)', () => {
  it('is the exact three-parameter function with a sourceURL trailer', () => {
    expect(wrapPluginSource('my-plugin', 'x = 1;')).toBe('(function anonymous(require,module,exports){x = 1;\n})\n//# sourceURL=plugin:my-plugin');
  });

  it('gives the module three arguments, a plain module object and the window as `this`', () => {
    const source = `globalThis.loaderProbe = {
      argc: arguments.length,
      same: module.exports === exports,
      keys: Object.keys(module),
      self: this === globalThis,
      require: typeof require,
    };
    module.exports = class {};`;
    evaluatePlugin('probe', source, () => undefined);
    expect(probe()).toEqual({ argc: 3, same: true, keys: ['exports'], self: true, require: 'function' });
  });

  it('keeps the line numbers of main.js in stack traces', () => {
    const source = '// line 1\n// line 2\nglobalThis.loaderProbe = new Error("where").stack;\nmodule.exports = class {};';
    evaluatePlugin('lines', source, () => undefined);
    expect(probe()).toMatch(/plugin:lines:3/);
  });

  it('keeps top-level declarations local to the wrapper', () => {
    evaluatePlugin('scoped', 'var leakedByPlugin = 1; module.exports = class {};', () => undefined);
    expect((globalThis as any).leakedByPlugin).toBeUndefined();
  });

  it('strips an inline base64 source map unless the file carries the installer marker', () => {
    const map = '//# sourceMappingURL=data:application/json;base64,AAAA';
    expect(wrapPluginSource('a', `x();\n${map}\n`)).not.toContain('sourceMappingURL');
    expect(wrapPluginSource('a', `x();\n${map}\n/* nosourcemap */`)).toContain('sourceMappingURL');
  });

  it('lets a syntax error propagate', () => {
    expect(() => evaluatePlugin('broken', 'this is not javascript', () => undefined)).toThrow(SyntaxError);
  });
});

describe('choosing the plugin class (plugin-loader §3.4, §9 item 3)', () => {
  it('prefers a truthy default export', () => {
    const chosen = evaluatePlugin('a', 'class A {} class B {} exports.default = A; exports.B = B; globalThis.loaderProbe = A;', () => undefined);
    expect(chosen).toBe(probe());
  });

  it('takes module.exports when there is no default', () => {
    const chosen = evaluatePlugin('a', 'class A {} module.exports = A; globalThis.loaderProbe = A;', () => undefined);
    expect(chosen).toBe(probe());
  });

  it('returns the empty exports object of a module that exports nothing', () => {
    // Truthy, so the caller fails with "is not a constructor", as observed upstream.
    expect(evaluatePlugin('empty', '', () => undefined)).toEqual({});
  });

  it('reports a module whose exports were replaced by something falsy', () => {
    expect(() => evaluatePlugin('none', 'module.exports = 0;', () => undefined)).toThrow('Failed to load plugin none. No exports detected.');
  });
});

describe('require (plugin-loader §3.3, §9 item 2)', () => {
  it('hands out one plain obsidian module object without a default key', () => {
    const require = createPluginRequire('p');
    const mod = require('obsidian') as Record<string, unknown>;
    expect(mod).toBe(createPluginRequire('other')('obsidian'));
    expect(mod).toBe(getObsidianModule());
    expect(Object.getPrototypeOf(mod)).toBe(Object.prototype);
    expect('default' in mod).toBe(false);
    expect(Object.getOwnPropertyNames(mod)).toEqual(expect.arrayContaining(['Plugin', 'Notice', 'TFile', 'normalizePath', 'moment', 'Platform']));
    expect(Object.getOwnPropertyNames(mod).length).toBeGreaterThanOrEqual(150);
    expect(typeof mod.Plugin).toBe('function');
  });

  it('returns registered modules, the same object for @codemirror/text and @codemirror/state', () => {
    const state = { marker: 'state' };
    const view = { marker: 'view' };
    registerPluginModules({ '@codemirror/state': state, '@codemirror/view': view });
    const require = createPluginRequire('p');
    expect(require('@codemirror/state')).toBe(state);
    expect(require('@codemirror/text')).toBe(state);
    expect(require('@codemirror/view')).toBe(view);
  });

  it('maps every legacy alias to its successor and logs the deprecation', () => {
    const modules = {
      '@codemirror/autocomplete': { id: 'autocomplete' },
      '@codemirror/commands': { id: 'commands' },
      '@codemirror/language': { id: 'language' },
      '@codemirror/view': { id: 'view' },
      '@codemirror/state': { id: 'state' },
    };
    registerPluginModules(modules);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const require = createPluginRequire('old-plugin');
    const aliases: Record<string, keyof typeof modules> = {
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
    for (const [alias, target] of Object.entries(aliases)) expect(require(alias)).toBe(modules[target]);
    expect(error).toHaveBeenCalledTimes(12);
    expect(String(error.mock.calls[0]?.[0])).toContain('old-plugin');
  });

  it('adds the PluginField stub to the view module and the old Prec names to the state module', () => {
    const EditorView = class {};
    const view = Object.freeze({ EditorView });
    const Prec = { highest: 'highest', high: 'high', lowest: 'lowest' } as Record<string, unknown>;
    registerPluginModules({ '@codemirror/view': view, '@codemirror/state': { Prec } });
    const required = createPluginRequire('p')('@codemirror/view') as Record<string, any>;
    // The export values are the very same objects; only the container differs.
    expect(required.EditorView).toBe(EditorView);
    expect(Object.keys(required.PluginField)).toEqual(['define', 'decorations', 'atomicRanges', 'scrollMargins']);
    expect(required.PluginField.define().from()).toEqual([]);
    expect(Prec).toMatchObject({ override: 'highest', extend: 'high', fallback: 'lowest' });
    // A module that already brings a PluginField is handed out untouched.
    const own = { PluginField: {} };
    registerPluginModules({ '@codemirror/view': own });
    expect(createPluginRequire('p')('@codemirror/view')).toBe(own);
  });

  it('returns undefined, without throwing, for everything else', () => {
    const require = createPluginRequire('p');
    for (const id of ['fs', 'path', 'electron', 'node:fs', 'moment', 'codemirror', 'anything-else', 'constructor', 'toString', '__proto__', '']) {
      expect(require(id)).toBeUndefined();
    }
    expect((require as (id: unknown) => unknown)(undefined)).toBeUndefined();
  });
});

describe('manifest validation (plugin-loader §2.2)', () => {
  it('accepts ordinary ids and rejects path tricks and device names', () => {
    for (const id of ['dataview', 'obsidian-tasks-plugin', 'a.b_c-1']) expect(isValidPluginId(id)).toBe(true);
    for (const id of ['', '.', '..', '__proto__', 'ends.', 'a/b', 'a b', 'con', 'NUL', 'com1', 'lpt9.txt', 'Aux.js', 5, null]) {
      expect(isValidPluginId(id)).toBe(false);
    }
  });

  it('needs an id and a name; version, author and description may be absent', () => {
    expect(isValidManifest({ id: 'a', name: 'A' })).toBe(true);
    expect(isValidManifest({ id: 'a', name: 'A', minAppVersion: '99.0.0', unknown: { x: 1 } })).toBe(true);
    expect(isValidManifest({ id: 'a' })).toBe(false);
    expect(isValidManifest({ id: 'a', name: 'A', version: 3 })).toBe(false);
    expect(isValidManifest({ id: 'a', name: 'A', author: {} })).toBe(false);
    expect(isValidManifest(null)).toBe(false);
  });
});
