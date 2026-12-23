// Test helper: tokenizes a document with the `hypermd` stream language and lists, per line, the
// line classes and the token class strings exactly as the syntax tree carries them.
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { getLegacyCodeMirror } from '../cm5-global';
import { StreamLanguage, lineClassNodeProp, tokenClassNodeProp } from '../cm/stream-language';

export interface LineTokens {
  /** Line class string (sorted), `''` when the line has none. */
  line: string;
  /** `[class string, text]` per token node, in document order. */
  tokens: Array<[string, string]>;
}

export function tokenize(doc: string, options: Record<string, unknown> = {}): LineTokens[] {
  const CM = getLegacyCodeMirror();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lang = StreamLanguage.define(CM.getMode({}, { name: 'hypermd', ...options }) as any);
  const state = EditorState.create({ doc, extensions: [lang] });
  const tree = ensureSyntaxTree(state, doc.length, 10_000)!;
  const out: LineTokens[] = doc.split('\n').map(() => ({ line: '', tokens: [] }));
  tree.iterate({
    enter(node) {
      if (node.type.isTop) return;
      const entry = out[state.doc.lineAt(node.from).number - 1]!;
      const lineClasses = node.type.prop(lineClassNodeProp), tokenClasses = node.type.prop(tokenClassNodeProp);
      if (lineClasses) entry.line = lineClasses;
      else if (tokenClasses) entry.tokens.push([tokenClasses, doc.slice(node.from, node.to)]);
    },
  });
  return out;
}

/** Tokens of a one-line document. */
export function lineTokens(text: string, options?: Record<string, unknown>): Array<[string, string]> {
  return tokenize(text, options)[0]!.tokens;
}

/** Line classes of every line of a document. */
export function lineClasses(doc: string, options?: Record<string, unknown>): string[] {
  return tokenize(doc, options).map((entry) => entry.line);
}
