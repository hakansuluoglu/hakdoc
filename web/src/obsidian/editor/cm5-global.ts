// The legacy `window.CodeMirror` global (design/compat/editor.md §1.4): CodeMirror 5 with its mode
// registry, the `markdown` and `hypermd` modes the editor language is built from, and the legacy
// language modes fenced code blocks are highlighted with. Plugins call `defineMode`,
// `registerHelper`, `defineMIME` and `getMode` on it while their `main.js` is evaluated, so boot
// installs it before any plugin loads.
import CodeMirror5 from 'codemirror';
import 'codemirror/addon/mode/overlay';
import 'codemirror/addon/runmode/runmode';
import 'codemirror/mode/meta';
import 'codemirror/mode/stex/stex';
import 'codemirror/mode/xml/xml';
import 'codemirror/mode/yaml/yaml';
import { defineHyperMDMode } from './modes/hypermd-mode';
import { defineMarkdownMode } from './modes/markdown-mode';

/* eslint-disable @typescript-eslint/no-explicit-any */
type LegacyCodeMirror = typeof CodeMirror5 & Record<string, any>;

const CM = CodeMirror5 as LegacyCodeMirror;

/** Legacy mode name (as in `CodeMirror.modeInfo[].mode`) → loader of the file that defines it. */
const lazyModes: Record<string, () => Promise<unknown>> = {
  clike: () => import('codemirror/mode/clike/clike'),
  clojure: () => import('codemirror/mode/clojure/clojure'),
  cmake: () => import('codemirror/mode/cmake/cmake'),
  coffeescript: () => import('codemirror/mode/coffeescript/coffeescript'),
  commonlisp: () => import('codemirror/mode/commonlisp/commonlisp'),
  css: () => import('codemirror/mode/css/css'),
  dart: () => import('codemirror/mode/dart/dart'),
  diff: () => import('codemirror/mode/diff/diff'),
  dockerfile: () => import('codemirror/mode/dockerfile/dockerfile'),
  elm: () => import('codemirror/mode/elm/elm'),
  erlang: () => import('codemirror/mode/erlang/erlang'),
  fortran: () => import('codemirror/mode/fortran/fortran'),
  go: () => import('codemirror/mode/go/go'),
  groovy: () => import('codemirror/mode/groovy/groovy'),
  haskell: () => import('codemirror/mode/haskell/haskell'),
  htmlmixed: () => import('codemirror/mode/htmlmixed/htmlmixed'),
  http: () => import('codemirror/mode/http/http'),
  javascript: () => import('codemirror/mode/javascript/javascript'),
  jinja2: () => import('codemirror/mode/jinja2/jinja2'),
  jsx: () => import('codemirror/mode/jsx/jsx'),
  julia: () => import('codemirror/mode/julia/julia'),
  lua: () => import('codemirror/mode/lua/lua'),
  mathematica: () => import('codemirror/mode/mathematica/mathematica'),
  mllike: () => import('codemirror/mode/mllike/mllike'),
  nginx: () => import('codemirror/mode/nginx/nginx'),
  octave: () => import('codemirror/mode/octave/octave'),
  pascal: () => import('codemirror/mode/pascal/pascal'),
  perl: () => import('codemirror/mode/perl/perl'),
  php: () => import('codemirror/mode/php/php'),
  powershell: () => import('codemirror/mode/powershell/powershell'),
  properties: () => import('codemirror/mode/properties/properties'),
  protobuf: () => import('codemirror/mode/protobuf/protobuf'),
  python: () => import('codemirror/mode/python/python'),
  r: () => import('codemirror/mode/r/r'),
  ruby: () => import('codemirror/mode/ruby/ruby'),
  rust: () => import('codemirror/mode/rust/rust'),
  sass: () => import('codemirror/mode/sass/sass'),
  scheme: () => import('codemirror/mode/scheme/scheme'),
  shell: () => import('codemirror/mode/shell/shell'),
  sparql: () => import('codemirror/mode/sparql/sparql'),
  sql: () => import('codemirror/mode/sql/sql'),
  swift: () => import('codemirror/mode/swift/swift'),
  toml: () => import('codemirror/mode/toml/toml'),
  vb: () => import('codemirror/mode/vb/vb'),
  verilog: () => import('codemirror/mode/verilog/verilog'),
  vue: () => import('codemirror/mode/vue/vue'),
};

const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let installed = false;

/**
 * Registers a callback that runs whenever a legacy mode has finished loading; every Markdown editor
 * then re-highlights. Returns the function that removes it.
 */
export function onLegacyModeLoaded(callback: () => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

/** Starts loading the legacy mode that defines `name`, if there is one that is not loaded yet. */
export function loadLegacyMode(name: string): Promise<void> | null {
  if (Object.prototype.hasOwnProperty.call(CM.modes, name)) return null;
  const loader = Object.prototype.hasOwnProperty.call(lazyModes, name) ? lazyModes[name] : undefined;
  if (!loader) return null;
  let pending = loading.get(name);
  if (!pending) {
    pending = loader().then(
      () => {
        for (const listener of [...listeners]) {
          try {
            listener();
          } catch (error) {
            console.error(error);
          }
        }
      },
      (error) => console.error(`[editor] could not load the "${name}" highlighting mode`, error),
    );
    loading.set(name, pending);
  }
  return pending;
}

/** The mode name a `getMode` spec asks for, resolved through the MIME table. */
function requestedModeName(spec: unknown): string | null {
  try {
    const resolved = CM.resolveMode(spec as any) as { name?: unknown } | undefined;
    return resolved && typeof resolved.name == 'string' ? resolved.name : null;
  } catch {
    return null;
  }
}

function install(): void {
  if (installed) return;
  installed = true;

  defineMarkdownMode(CM);
  defineHyperMDMode(CM);

  // Legacy language modes are loaded the first time something asks for one that is missing: the
  // call answers with the null mode, and the editors re-highlight when the mode has arrived.
  const getMode = CM.getMode;
  CM.getMode = function (this: unknown, options: any, spec: any) {
    const mode = getMode.call(this, options, spec);
    if (mode && mode.name == 'null' && spec) {
      let name = requestedModeName(spec);
      if (name == 'null' && typeof spec == 'string') {
        // An unknown MIME type or language name: ask the mode table which mode would define it.
        const info = CM.findModeByMIME?.(spec) ?? CM.findModeByName?.(spec);
        name = info ? info.mode : spec;
      }
      if (name && name != 'null') void loadLegacyMode(name);
    }
    return mode;
  };
}

/**
 * Publishes CodeMirror 5 as `win.CodeMirror` (an ordinary, extensible object) with the `hypermd`
 * mode registered. Idempotent. Returns the object.
 */
export function installCodeMirrorGlobal(win: Window & typeof globalThis = window): LegacyCodeMirror {
  install();
  (win as unknown as { CodeMirror: unknown }).CodeMirror = CM;
  return CM;
}

/** The CodeMirror 5 object without touching any window (modes registered). */
export function getLegacyCodeMirror(): LegacyCodeMirror {
  install();
  return CM;
}
