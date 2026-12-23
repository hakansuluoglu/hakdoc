import { ensureSyntaxTree, language } from '@codemirror/language';
import { EditorState, Prec } from '@codemirror/state';
import { afterEach, describe, expect, it } from 'vitest';
import { getLegacyCodeMirror, installCodeMirrorGlobal, loadLegacyMode, onLegacyModeLoaded } from './cm5-global';
import { StreamLanguage, tokenClassNodeProp } from './cm/stream-language';
import { tokenize } from './testing/tokens';

/* eslint-disable @typescript-eslint/no-explicit-any */
const CM = getLegacyCodeMirror() as any;

afterEach(() => {
  delete (window as any).CodeMirror;
});

describe('installCodeMirrorGlobal', () => {
  it('publishes one extensible CodeMirror 5 object with the mode API', () => {
    const fakeWindow = {} as any;
    const first = installCodeMirrorGlobal(fakeWindow);
    expect(fakeWindow.CodeMirror).toBe(first);
    expect(installCodeMirrorGlobal(fakeWindow)).toBe(first);
    installCodeMirrorGlobal();
    expect((window as any).CodeMirror).toBe(first);
    expect(typeof first.version).toBe('string');
    expect(first.version.startsWith('5.')).toBe(true);
    for (const name of ['defineMode', 'defineMIME', 'registerHelper', 'getMode', 'resolveMode', 'startState', 'copyState', 'innerMode', 'StringStream', 'overlayMode', 'findModeByName', 'runMode']) {
      expect(typeof first[name], name).toBe('function');
    }
    expect(typeof first.modes).toBe('object');
    expect(typeof first.mimeModes).toBe('object');
    expect(Array.isArray(first.modeInfo)).toBe(true);
    expect(String(first.Pass)).toBe('CodeMirror.Pass');
    expect(Object.isExtensible(first)).toBe(true);
    first.customOverlayMode = () => null;
    expect(typeof first.customOverlayMode).toBe('function');
    delete first.customOverlayMode;
  });

  it('has the hypermd mode and the modes it is built from', () => {
    const mode = CM.getMode({}, { name: 'hypermd' });
    expect(mode.name).toBe('hypermd');
    expect(CM.getMode({}, 'hypermd').name).toBe('hypermd');
    expect(CM.getMode({}, 'text/x-hypermd').name).toBe('hypermd');
    for (const name of ['markdown', 'xml', 'yaml', 'stex']) expect(CM.getMode({}, name).name, name).toBe(name);
    expect(CM.getMode({}, 'no-such-mode').name).toBe('null');
  });

  it('lets a plugin define modes, MIME types and helpers', () => {
    CM.defineMode('plugin-mode', () => ({ token: (stream: any) => (stream.skipToEnd(), 'keyword') }));
    CM.defineMIME('text/x-plugin', 'plugin-mode');
    CM.registerHelper('fold', 'plugin-mode', () => null);
    try {
      expect(CM.getMode({}, 'text/x-plugin').name).toBe('plugin-mode');
      expect(typeof CM.fold['plugin-mode']).toBe('function');
    } finally {
      delete CM.modes['plugin-mode'];
      delete CM.mimeModes['text/x-plugin'];
    }
  });
});

describe('the editor language', () => {
  it('is a stream language named hypermd over the legacy mode', () => {
    const lang = StreamLanguage.define(CM.getMode({}, { name: 'hypermd' }));
    const state = EditorState.create({ doc: '# Title', extensions: [lang] });
    expect(state.facet(language)!.name).toBe('hypermd');
    expect(ensureSyntaxTree(state, 7, 1000)!.type.name).toBe('Document');
  });

  it('accepts a plugin mode that overlays hypermd, at high precedence (Templater)', () => {
    // An overlay in the style of CodeMirror 5's overlayMode: `<% … %>` gets its own tokens, the rest
    // comes from hypermd.
    CM.defineMode('probe-templater', (config: any) =>
      CM.overlayMode(CM.getMode(config, 'hypermd'), {
        token(stream: any) {
          if (stream.match('<%')) {
            while (!stream.eol() && !stream.match('%>', false)) stream.next();
            stream.match('%>');
            return 'templater-command';
          }
          while (stream.next() != null && !stream.match('<%', false)) {
            /* skip */
          }
          return null;
        },
      }),
    );
    try {
      const base = StreamLanguage.define(CM.getMode({}, { name: 'hypermd' }));
      const overlay = Prec.high(StreamLanguage.define(CM.getMode({}, 'probe-templater')));
      const doc = '**b** <% tp.x %>';
      const state = EditorState.create({ doc, extensions: [overlay, base] });
      const tree = ensureSyntaxTree(state, doc.length, 1000)!;
      const names: string[] = [];
      tree.iterate({ enter: (node) => void (node.type.prop(tokenClassNodeProp) && names.push(node.type.prop(tokenClassNodeProp)!)) });
      expect(names).toContain('strong');
      expect(names.some((name) => name.split(' ').includes('templater-command'))).toBe(true);
    } finally {
      delete CM.modes['probe-templater'];
    }
  });
});

describe('legacy language modes', () => {
  it('loads a missing mode on demand and tells the listeners', async () => {
    expect(loadLegacyMode('no-such-mode')).toBeNull();
    expect(loadLegacyMode('xml')).toBeNull();
    delete CM.modes.toml;
    let calls = 0;
    const off = onLegacyModeLoaded(() => calls++);
    // The first highlight of a fence answers with the plain block and starts the load.
    expect(tokenize('```toml\nkey = 1\n```')[1]!.tokens).toEqual([['hmd-codeblock', 'key = 1']]);
    await loadLegacyMode('toml');
    await new Promise((resolve) => setTimeout(resolve, 0));
    off();
    expect(typeof CM.modes.toml).toBe('function');
    expect(calls).toBeGreaterThan(0);
    const again = tokenize('```toml\nkey = 1\n```')[1]!.tokens;
    expect(again.some(([cls]) => cls.split(' ').includes('hmd-codeblock') && cls != 'hmd-codeblock')).toBe(true);
  });

  it('resolves a language name through the mode table', async () => {
    // "js" is an alias in CodeMirror's mode table for the javascript mode.
    CM.getMode({}, CM.findModeByName('js').mime);
    await loadLegacyMode('javascript');
    expect(tokenize('```js\nlet a\n```')[1]!.tokens[0]).toEqual(['hmd-codeblock keyword', 'let']);
  });
});
