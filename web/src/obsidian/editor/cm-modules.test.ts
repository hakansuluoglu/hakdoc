import * as stockLanguage from '@codemirror/language';
import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language';
import * as stockState from '@codemirror/state';
import { EditorState, Prec } from '@codemirror/state';
import * as stockView from '@codemirror/view';
import { EditorView } from '@codemirror/view';
import { Tree } from '@lezer/common';
import { describe, expect, it, vi } from 'vitest';
import { codemirrorModules, deprecatedCodemirrorModules, languageModule, viewModule } from './cm-modules';
import { ignoreSpellcheckToken, lineHighlighter } from './cm/line-highlighter';
import { StreamLanguage, StringStream, lineClassNodeProp, tokenClassNodeProp } from './cm/stream-language';

const PRIMARY = [
  '@codemirror/autocomplete',
  '@codemirror/collab',
  '@codemirror/commands',
  '@codemirror/language',
  '@codemirror/lint',
  '@codemirror/search',
  '@codemirror/state',
  '@codemirror/text',
  '@codemirror/view',
  '@lezer/common',
  '@lezer/lr',
  '@lezer/highlight',
];

const ALIASES: Record<string, string> = {
  '@codemirror/closebrackets': '@codemirror/autocomplete',
  '@codemirror/comment': '@codemirror/commands',
  '@codemirror/fold': '@codemirror/language',
  '@codemirror/gutter': '@codemirror/view',
  '@codemirror/highlight': '@codemirror/language',
  '@codemirror/history': '@codemirror/commands',
  '@codemirror/matchbrackets': '@codemirror/language',
  '@codemirror/panel': '@codemirror/view',
  '@codemirror/rangeset': '@codemirror/state',
  '@codemirror/rectangular-selection': '@codemirror/view',
  '@codemirror/stream-parser': '@codemirror/language',
  '@codemirror/tooltip': '@codemirror/view',
};

/** Flat dump of a tree: every node except the top one. */
function dump(tree: Tree, doc: string): Array<{ name: string; text: string; depth: number; token?: string; line?: string }> {
  const out: Array<{ name: string; text: string; depth: number; token?: string; line?: string }> = [];
  let depth = -1;
  tree.iterate({
    enter(node) {
      depth++;
      if (node.type.isTop) return;
      const entry: { name: string; text: string; depth: number; token?: string; line?: string } = {
        name: node.name,
        text: doc.slice(node.from, node.to),
        depth,
      };
      const token = node.type.prop(tokenClassNodeProp), line = node.type.prop(lineClassNodeProp);
      if (token) entry.token = token;
      if (line) entry.line = line;
      out.push(entry);
    },
    leave() {
      depth--;
    },
  });
  return out;
}

/** A toy mode: words are tokens, `#` lines are headers, `!` starts a style given literally in braces. */
const toyMode = {
  name: 'toy',
  startState: () => ({ n: 0 }),
  token(stream: StringStream, state: { n: number }): string | null {
    if (stream.sol() && stream.peek() == '#') {
      stream.skipToEnd();
      return 'header line-HyperMD-header line-background-HyperMD-header-bg header-1';
    }
    if (stream.match(/^\{([^}]*)\}/)) {
      const style = stream.current().slice(1, -1);
      return style == 'null' ? null : style;
    }
    if (stream.eatSpace()) return null;
    stream.match(/^[^\s{]+/);
    state.n++;
    return 'word';
  },
  blankLine: () => 'line-blank-line',
};

function parse(doc: string, mode: any = toyMode): Tree {
  const lang = StreamLanguage.define(mode);
  const state = EditorState.create({ doc, extensions: [lang] });
  return ensureSyntaxTree(state, doc.length, 5000)!;
}

describe('codemirrorModules', () => {
  it('holds exactly the primary ids and the twelve legacy aliases', () => {
    expect(Object.keys(codemirrorModules).sort()).toEqual([...PRIMARY, ...Object.keys(ALIASES)].sort());
    expect([...deprecatedCodemirrorModules].sort()).toEqual(Object.keys(ALIASES).sort());
  });

  it('gives every alias the same object as its target', () => {
    for (const [alias, target] of Object.entries(ALIASES)) expect(codemirrorModules[alias]).toBe(codemirrorModules[target]);
    expect(codemirrorModules['@codemirror/text']).toBe(codemirrorModules['@codemirror/state']);
  });

  it('hands out extensible plain objects holding the very classes the editor uses', () => {
    const state = codemirrorModules['@codemirror/state'] as typeof stockState;
    const view = codemirrorModules['@codemirror/view'] as typeof stockView;
    expect(state.EditorState).toBe(stockState.EditorState);
    expect(state.StateField).toBe(stockState.StateField);
    expect(view.EditorView).toBe(stockView.EditorView);
    expect(view.ViewPlugin).toBe(stockView.ViewPlugin);
    expect(Object.isExtensible(view)).toBe(true);
    for (const id of PRIMARY) {
      const mod = codemirrorModules[id] as Record<string, unknown>;
      expect(Object.getPrototypeOf(mod)).toBe(Object.prototype);
      expect('default' in mod).toBe(false);
    }
  });

  it('keeps every stock export name and adds only the host ones', () => {
    const extra = (mod: Record<string, unknown>, stock: object): string[] =>
      Object.keys(mod).filter((key) => !(key in stock)).sort();
    expect(extra(languageModule, stockLanguage)).toEqual(['ignoreSpellcheckToken', 'lineClassNodeProp', 'lineHighlighter', 'tokenClassNodeProp']);
    expect(extra(viewModule, stockView)).toEqual(['PluginField']);
    for (const key of Object.keys(stockLanguage)) expect(key in languageModule).toBe(true);
    for (const key of Object.keys(stockView)) expect(key in viewModule).toBe(true);
  });

  it('replaces the stream language and stream in the language module', () => {
    expect(languageModule.StreamLanguage).toBe(StreamLanguage);
    expect(languageModule.StringStream).toBe(StringStream);
    expect(languageModule.StreamLanguage).not.toBe(stockLanguage.StreamLanguage);
    expect(languageModule.syntaxTree).toBe(stockLanguage.syntaxTree);
    expect(languageModule.tokenClassNodeProp).toBe(tokenClassNodeProp);
    expect(languageModule.lineClassNodeProp).toBe(lineClassNodeProp);
    expect(languageModule.ignoreSpellcheckToken).toBe(ignoreSpellcheckToken);
    expect(languageModule.lineHighlighter).toBe(lineHighlighter);
  });

  it('provides the PluginField stub', () => {
    const field = viewModule.PluginField as Record<string, { from(): unknown }>;
    expect(Object.keys(field)).toEqual(['define', 'decorations', 'atomicRanges', 'scrollMargins']);
    for (const key of Object.keys(field)) expect(field[key]!.from()).toBeUndefined();
  });

  it('aliases the 0.19 precedence names', () => {
    const prec = Prec as unknown as Record<string, unknown>;
    expect(prec.override).toBe(Prec.highest);
    expect(prec.extend).toBe(Prec.high);
    expect(prec.fallback).toBe(Prec.lowest);
  });

  it('turns EditContext off before any view exists', () => {
    expect((EditorView as unknown as { EDIT_CONTEXT: boolean }).EDIT_CONTEXT).toBe(false);
  });

  it('accepts the pre-0.20 tree.iterate callback form and logs once', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tree = parse('one two');
    const seen: Array<[string, number, number]> = [];
    (tree as any).iterate({ enter: (type: { name: string }, from: number, to: number) => void seen.push([type.name, from, to]) });
    expect(seen).toEqual([
      ['Document', 0, 7],
      ['word', 0, 3],
      ['word', 4, 7],
    ]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain('[CM6] tree.iterate has changed syntax.');
    const modern: string[] = [];
    tree.iterate({ enter: (node) => void modern.push(node.name) });
    expect(modern).toEqual(['Document', 'word', 'word']);
    error.mockRestore();
  });
});

describe('StreamLanguage (class-named nodes)', () => {
  it('names the language after the mode and the top node Document', () => {
    const lang = StreamLanguage.define(toyMode);
    const state = EditorState.create({ doc: 'a', extensions: [lang] });
    expect(state.facet(language)).toBe(lang);
    expect(state.facet(language)!.name).toBe('toy');
    expect(syntaxTree(state).type.name).toBe('Document');
    expect(lang instanceof stockLanguage.Language).toBe(true);
  });

  it('sorts the style in code-unit order, keeps duplicates and replaces spaces with underscores', () => {
    const doc = '{strong formatting HyperMD-x formatting-strong}{b  a b}';
    expect(dump(parse(doc), doc)).toEqual([
      { name: 'HyperMD-x_formatting_formatting-strong_strong', text: '{strong formatting HyperMD-x formatting-strong}', depth: 1, token: 'HyperMD-x formatting formatting-strong strong' },
      { name: 'a_b_b', text: '{b  a b}', depth: 1, token: 'a b b' },
    ]);
  });

  it('merges touching tokens of one class and emits no node for unstyled text', () => {
    const doc = '{x}{x} {x}{null}{x}';
    expect(dump(parse(doc), doc)).toEqual([
      { name: 'x', text: '{x}{x}', depth: 1, token: 'x' },
      { name: 'x', text: '{x}', depth: 1, token: 'x' },
      { name: 'x', text: '{x}', depth: 1, token: 'x' },
    ]);
  });

  it('wraps a line that has line classes in a node spanning the whole line', () => {
    const doc = '# Title\nplain {em line-HyperMD-quote} x\n\nend';
    expect(dump(parse(doc), doc)).toEqual([
      { name: 'HyperMD-header_HyperMD-header-bg', text: '# Title', depth: 1, line: 'HyperMD-header HyperMD-header-bg' },
      { name: 'header_header-1', text: '# Title', depth: 2, token: 'header header-1' },
      { name: 'HyperMD-quote', text: 'plain {em line-HyperMD-quote} x', depth: 1, line: 'HyperMD-quote' },
      { name: 'word', text: 'plain', depth: 2, token: 'word' },
      { name: 'em', text: '{em line-HyperMD-quote}', depth: 2, token: 'em' },
      { name: 'word', text: 'x', depth: 2, token: 'word' },
      { name: 'blank-line', text: '', depth: 1, line: 'blank-line' },
      { name: 'word', text: 'end', depth: 1, token: 'word' },
    ]);
  });

  it('never emits the internal parse-next flag', () => {
    const doc = '{a line-parse-next}\n{b line-parse-next line-z}';
    expect(dump(parse(doc), doc)).toEqual([
      { name: 'a', text: '{a line-parse-next}', depth: 1, token: 'a' },
      { name: 'z', text: '{b line-parse-next line-z}', depth: 1, line: 'z' },
      { name: 'b', text: '{b line-parse-next line-z}', depth: 2, token: 'b' },
    ]);
  });

  it('works for a mode that wraps another mode (plugin overlays)', () => {
    const overlay = {
      name: 'wrapped',
      startState: () => ({ inner: toyMode.startState() }),
      copyState: (s: { inner: { n: number } }) => ({ inner: { ...s.inner } }),
      token(stream: StringStream, state: { inner: { n: number } }): string | null {
        if (stream.match('<%')) return 'templater-open';
        return toyMode.token(stream, state.inner);
      },
    };
    const doc = '<% word';
    expect(dump(parse(doc, overlay), doc).map((n) => n.name)).toEqual(['templater-open', 'word']);
  });

  it('gives each line a look-ahead to the following lines', () => {
    const peeks: string[] = [];
    const mode = {
      token(stream: StringStream): string | null {
        if (stream.sol()) peeks.push(`${stream.lookAhead(1)}|${stream.lookAhead(2)}`);
        stream.skipToEnd();
        return 'x';
      },
    };
    parse('one\ntwo\nthree', mode);
    expect(peeks).toEqual(['two|three', 'three|', '|']);
  });

  it('re-tokenizes a line whose look-ahead target changed', () => {
    // A line is "head" when the next line is "===".
    const mode = {
      token(stream: StringStream): string | null {
        const head = stream.sol() && stream.lookAhead(1) == '===';
        stream.skipToEnd();
        return head ? 'head' : 'body';
      },
    };
    const lang = StreamLanguage.define(mode);
    const filler = 'filler line of text\n'.repeat(60);
    const doc = `${filler}title\nxxx\n${filler}`;
    let state = EditorState.create({ doc, extensions: [lang] });
    ensureSyntaxTree(state, doc.length, 5000);
    const at = filler.length + 'title\n'.length;
    state = state.update({ changes: { from: at, to: at + 3, insert: '===' } }).state;
    const tree = ensureSyntaxTree(state, state.doc.length, 5000)!;
    expect(tree.resolveInner(filler.length + 1, 1).name).toBe('head');
  });

  it('treats a CodeMirror.Pass indent result as no opinion', () => {
    const pass = { toString: () => 'CodeMirror.Pass' };
    const lang = StreamLanguage.define({ token: (s: StringStream) => (s.skipToEnd(), null), indent: () => pass });
    const state = EditorState.create({ doc: 'a\nb', extensions: [lang] });
    expect(stockLanguage.getIndentation(state, 2)).toBeNull();
    const lang2 = StreamLanguage.define({ token: (s: StringStream) => (s.skipToEnd(), null), indent: () => 6 });
    expect(stockLanguage.getIndentation(EditorState.create({ doc: 'a\nb', extensions: [lang2] }), 2)).toBe(6);
  });
});

describe('StringStream', () => {
  it('takes the look-ahead callback as its fourth argument and the indent override as its fifth', () => {
    expect(StringStream.length).toBe(5);
    const stream = new StringStream('  abc', 4, 2, (n) => `line${n}`, 7);
    expect(stream.lookAhead(2)).toBe('line2');
    expect(stream.indentation()).toBe(7);
    expect(new StringStream('x', 4, 2).lookAhead(1)).toBe('');
  });

  it('hides leading characters from sol, column and indentation', () => {
    // As in CodeMirror 5: the hidden prefix is subtracted from the measured columns.
    const stream = new StringStream('  \tabc', 4, 2);
    stream.pos = stream.start = 2;
    expect(stream.sol()).toBe(false);
    expect(stream.indentation()).toBe(4);
    const inside = stream.hideFirstChars(2, () => ({ sol: stream.sol(), indent: stream.indentation(), column: stream.column() }));
    expect(inside).toEqual({ sol: true, indent: 2, column: 0 });
    expect(stream.lineStart).toBe(0);
    expect(stream.sol()).toBe(false);
  });
});
