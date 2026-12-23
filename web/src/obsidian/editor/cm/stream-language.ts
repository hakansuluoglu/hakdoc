// A variant of CodeMirror's stream-parser language (`StreamLanguage`, `StringStream`) whose syntax
// tree carries the token *class lists* instead of highlight tags (design/compat/editor.md §1.3, §5.1).
//
// Forked from two MIT-licensed packages by Marijn Haverbeke and contributors:
//   - @codemirror/language 6.13 (`src/stream-parser.ts`)
//   - @codemirror/streamparser 6.0 (`src/index.ts`, the `StringStream` class)
// Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others. MIT License.
//
// What differs from stock:
//   - every token's style string is split on spaces, `line-…` entries go to a per-line set, the rest
//     is sorted and becomes the node name (spaces → `_`) and the `tokenClassNodeProp` value;
//   - a line with line classes gets a node spanning the whole line, parent of that line's tokens,
//     carrying `lineClassNodeProp`;
//   - `StringStream` takes a look-ahead callback as its 4th argument and has `hideFirstChars`, as in
//     CodeMirror 5;
//   - a state is only reused for incremental parsing when the look-ahead it was computed with stays
//     inside the unchanged text.
import {
  Language,
  ParseContext,
  defineLanguageFacet,
  getIndentUnit,
  indentNodeProp,
  languageDataProp,
  type IndentContext,
  type TreeIndentContext,
} from '@codemirror/language';
import type { EditorState, Facet } from '@codemirror/state';
import { NodeProp, NodeSet, NodeType, Parser, Tree, type Input, type PartialParse, type TreeFragment } from '@lezer/common';

/** Space-separated token names of a token node. */
export const tokenClassNodeProp = new NodeProp<string>();
/** Space-separated line class names of a line node. */
export const lineClassNodeProp = new NodeProp<string>();

const enum C {
  ChunkSize = 512,
  MaxDistanceBeforeViewport = 100_000,
  MaxIndentScanDist = 10_000,
  MaxLineLength = 10_000,
  /** Lines a `line-parse-next` chain may pull in past the chunk limit. */
  MaxParseNext = 200,
}

function countCol(string: string, end: number | null, tabSize: number, startIndex = 0, startValue = 0): number {
  if (end == null) {
    end = string.search(/[^\s ]/);
    if (end == -1) end = string.length;
  }
  let n = startValue;
  for (let i = startIndex; i < end; i++) {
    if (string.charCodeAt(i) == 9) n += tabSize - (n % tabSize);
    else n++;
  }
  return n;
}

/** Encapsulates a single line of input, given to stream syntax code which uses it to tokenize the content. */
export class StringStream {
  string: string;
  tabSize: number;
  indentUnit: number;
  /** The current position on the line. */
  pos = 0;
  /** The start position of the current token. */
  start = 0;
  /** Start of the visible part of the line; moved by `hideFirstChars`. */
  lineStart = 0;
  lastColumnPos = 0;
  lastColumnValue = 0;
  lineOracle: ((n: number) => string | undefined) | undefined;
  overrideIndent: number | undefined;

  constructor(
    string: string,
    tabSize: number,
    indentUnit: number,
    lookAhead?: (n: number) => string | undefined,
    overrideIndent?: number,
  ) {
    this.string = string;
    this.tabSize = tabSize || 8;
    this.indentUnit = indentUnit;
    this.lineOracle = lookAhead;
    this.overrideIndent = overrideIndent;
  }

  eol(): boolean {
    return this.pos >= this.string.length;
  }
  sol(): boolean {
    return this.pos == this.lineStart;
  }
  peek(): string | undefined {
    return this.string.charAt(this.pos) || undefined;
  }
  next(): string | void {
    if (this.pos < this.string.length) return this.string.charAt(this.pos++);
  }
  eat(match: string | RegExp | ((ch: string) => boolean)): string | void {
    const ch = this.string.charAt(this.pos);
    let ok: unknown;
    if (typeof match == 'string') ok = ch == match;
    else ok = ch && (match instanceof RegExp ? match.test(ch) : match(ch));
    if (ok) {
      ++this.pos;
      return ch;
    }
  }
  eatWhile(match: string | RegExp | ((ch: string) => boolean)): boolean {
    const start = this.pos;
    while (this.eat(match)) {
      /* advance */
    }
    return this.pos > start;
  }
  eatSpace(): boolean {
    const start = this.pos;
    while (/[\s ]/.test(this.string.charAt(this.pos))) ++this.pos;
    return this.pos > start;
  }
  skipToEnd(): void {
    this.pos = this.string.length;
  }
  skipTo(ch: string): boolean | void {
    const found = this.string.indexOf(ch, this.pos);
    if (found > -1) {
      this.pos = found;
      return true;
    }
  }
  backUp(n: number): void {
    this.pos -= n;
  }
  column(): number {
    if (this.lastColumnPos < this.start) {
      this.lastColumnValue = countCol(this.string, this.start, this.tabSize, this.lastColumnPos, this.lastColumnValue);
      this.lastColumnPos = this.start;
    }
    return this.lastColumnValue - (this.lineStart ? countCol(this.string, this.lineStart, this.tabSize) : 0);
  }
  indentation(): number {
    if (this.overrideIndent != null) return this.overrideIndent;
    return countCol(this.string, null, this.tabSize) - (this.lineStart ? countCol(this.string, this.lineStart, this.tabSize) : 0);
  }
  match(pattern: string | RegExp, consume?: boolean, caseInsensitive?: boolean): boolean | RegExpMatchArray | null {
    if (typeof pattern == 'string') {
      const cased = (str: string): string => (caseInsensitive ? str.toLowerCase() : str);
      const substr = this.string.substr(this.pos, pattern.length);
      if (cased(substr) == cased(pattern)) {
        if (consume !== false) this.pos += pattern.length;
        return true;
      }
      return null;
    }
    const match = this.string.slice(this.pos).match(pattern);
    if (match && (match.index ?? 0) > 0) return null;
    if (match && consume !== false) this.pos += match[0].length;
    return match;
  }
  current(): string {
    return this.string.slice(this.start, this.pos);
  }
  /** Runs `inner` with the first `n` characters of the line hidden from `sol`, `column` and `indentation`. */
  hideFirstChars<T>(n: number, inner: () => T): T {
    this.lineStart += n;
    try {
      return inner();
    } finally {
      this.lineStart -= n;
    }
  }
  /** Text of the n-th following line, `""` past the end of the input. */
  lookAhead(n: number): string {
    const oracle = this.lineOracle;
    return (oracle && oracle(n)) || '';
  }
  /** CodeMirror 5 compatibility: modes with a `baseToken` hook are not supported, so this is always empty. */
  baseToken(): null {
    return null;
  }
}

/** The CodeMirror-5-shaped mode object a stream language is built from. */
export interface StreamParser<State> {
  name?: string;
  startState?(indentUnit: number): State;
  token(stream: StringStream, state: State): string | null;
  blankLine?(state: State, indentUnit: number): string | null | void;
  copyState?(state: State): State;
  indent?(state: State, textAfter: string, context: IndentContext): number | null | unknown;
  languageData?: { [name: string]: any };
  tokenTable?: { [name: string]: unknown };
  mergeTokens?: boolean;
}

interface FullParser<State> {
  name: string;
  token(stream: StringStream, state: State): string | null;
  blankLine(state: State, indentUnit: number): string | null | void;
  startState(indentUnit: number): State;
  copyState(state: State): State;
  indent(state: State, textAfter: string, context: IndentContext): number | null | unknown;
  languageData: { [name: string]: any };
  mergeTokens: boolean;
}

function fullParser<State>(spec: StreamParser<State>): FullParser<State> {
  return {
    name: spec.name || '',
    token: spec.token.bind(spec),
    blankLine: spec.blankLine ? spec.blankLine.bind(spec) : () => {},
    startState: spec.startState ? spec.startState.bind(spec) : () => true as unknown as State,
    copyState: spec.copyState ? spec.copyState.bind(spec) : defaultCopyState,
    indent: spec.indent ? spec.indent.bind(spec) : () => null,
    languageData: spec.languageData || {},
    mergeTokens: spec.mergeTokens !== false,
  };
}

function defaultCopyState<State>(state: State): State {
  if (typeof state != 'object' || state == null) return state;
  const newState: Record<string, unknown> = {};
  for (const prop in state) {
    const val = (state as Record<string, unknown>)[prop];
    newState[prop] = val instanceof Array ? val.slice() : val;
  }
  return newState as State;
}

const IndentedFrom = new WeakMap<EditorState, number>();

// One global table of node types, interned by class string (id = insertion order).
const typeArray: NodeType[] = [NodeType.none];
const nodeSet = new NodeSet(typeArray);
const byName: Record<string, number> = Object.create(null);

function internType(cls: string, line: boolean): number {
  const known = byName[cls];
  if (known != null) return known;
  const prop = line ? lineClassNodeProp : tokenClassNodeProp;
  const type = NodeType.define({ id: typeArray.length, name: cls.replace(/ /g, '_'), props: [[prop, cls]] });
  typeArray.push(type);
  return (byName[cls] = type.id);
}

const LINE_CLASS = /^line-(?:background-)?(.*)$/;

function sortedKey(parts: string[]): string {
  return parts.length > 1 ? parts.sort().join(' ') : parts[0] || '';
}

/**
 * Splits a style string into its token class string; `line-…` entries are moved into `lineClasses`.
 * Duplicates are kept, empty entries dropped, the rest sorted in code-unit order.
 */
function splitStyle(style: string | null | void, lineClasses: string[] | null): string {
  if (!style) return '';
  if (style.indexOf(' ') < 0 && style.charCodeAt(0) != 108 /* l */) return style;
  const tokens: string[] = [];
  for (const part of style.split(' ')) {
    if (!part) continue;
    const m = LINE_CLASS.exec(part);
    if (m) {
      if (lineClasses && m[1] && lineClasses.indexOf(m[1]) < 0) lineClasses.push(m[1]);
    } else {
      tokens.push(part);
    }
  }
  return sortedKey(tokens);
}

/** A language based on a CodeMirror-5-style stream mode, producing class-named nodes. */
export class StreamLanguage<State> extends Language {
  /** @internal */
  streamParser: FullParser<State>;
  /** @internal */
  stateAfter: NodeProp<State>;
  /** @internal End of the furthest look-ahead of the chunk, as an absolute offset from the chunk start. */
  lookAheadAfter: NodeProp<number>;
  /** @internal */
  topNode: NodeType;

  private constructor(parser: StreamParser<State>) {
    const data = defineLanguageFacet(parser.languageData);
    const p = fullParser(parser);
    // eslint-disable-next-line prefer-const
    let self: StreamLanguage<State>;
    const impl = new (class extends Parser {
      createParse(input: Input, fragments: readonly TreeFragment[], ranges: readonly { from: number; to: number }[]): PartialParse {
        return new Parse(self, input, fragments, ranges);
      }
    })();
    super(data, impl, [], parser.name);
    this.topNode = docID(data, this);
    self = this;
    this.streamParser = p;
    this.stateAfter = new NodeProp<State>({ perNode: true });
    this.lookAheadAfter = new NodeProp<number>({ perNode: true });
  }

  /** Define a stream language. */
  static define<State>(spec: StreamParser<State>): StreamLanguage<State> {
    return new StreamLanguage(spec);
  }

  /** @internal */
  getIndent(cx: TreeIndentContext): number | null {
    const tree = cx.node;
    let from: number | undefined = undefined;
    // `options` is internal to the stock IndentContext.
    const { overrideIndentation } = (cx as unknown as { options: { overrideIndentation?: (pos: number) => number } }).options;
    if (overrideIndentation) {
      from = IndentedFrom.get(cx.state);
      if (from != null && from < cx.pos - 1e4) from = undefined;
    }
    const start = tree.tree ? findState(this, tree.tree, tree.from, tree.from, from ?? cx.pos) : null;
    let statePos: number, state: State;
    if (start) {
      state = start.state;
      statePos = start.pos + 1;
    } else {
      state = this.streamParser.startState(cx.unit);
      statePos = tree.from;
    }
    if (cx.pos - statePos > C.MaxIndentScanDist) return null;
    const doc = cx.state.doc;
    while (statePos < cx.pos) {
      const line = doc.lineAt(statePos), end = Math.min(cx.pos, line.to);
      if (line.length) {
        const indentation = overrideIndentation ? overrideIndentation(line.from) : -1;
        const lineNo = line.number;
        const stream = new StringStream(
          line.text,
          cx.state.tabSize,
          cx.unit,
          (n) => (lineNo + n <= doc.lines ? doc.line(lineNo + n).text : ''),
          indentation < 0 ? undefined : indentation,
        );
        while (stream.pos < end - line.from) readToken(this.streamParser.token, stream, state);
      } else {
        this.streamParser.blankLine(state, cx.unit);
      }
      if (end == cx.pos) break;
      statePos = line.to + 1;
    }
    const line = cx.lineAt(cx.pos);
    if (overrideIndentation && from == null) IndentedFrom.set(cx.state, line.from);
    const result = this.streamParser.indent(state, /^\s*(.*)/.exec(line.text)![1]!, cx);
    // CodeMirror 5 modes answer `CodeMirror.Pass` (an object whose string form is "CodeMirror.Pass")
    // for "no opinion".
    if (result == null || (typeof result != 'number' && String(result) == 'CodeMirror.Pass')) return null;
    return typeof result == 'number' ? result : null;
  }

  get allowsNesting(): boolean {
    return false;
  }
}

function findState<State>(
  lang: StreamLanguage<State>,
  tree: Tree,
  off: number,
  startPos: number,
  before: number,
): { state: State; pos: number } | null {
  const state = off >= startPos && off + tree.length <= before && tree.prop(lang.stateAfter);
  if (state) {
    // A state computed while peeking at lines past `before` depends on text that may have changed.
    const peeked = tree.prop(lang.lookAheadAfter);
    if (peeked == null || off + peeked <= before) return { state: lang.streamParser.copyState(state), pos: off + tree.length };
  }
  for (let i = tree.children.length - 1; i >= 0; i--) {
    const child = tree.children[i], pos = off + tree.positions[i]!;
    const found = child instanceof Tree && pos < before && findState(lang, child, pos, startPos, before);
    if (found) return found;
  }
  return null;
}

function cutTree<State>(lang: StreamLanguage<State>, tree: Tree, from: number, to: number, inside: boolean): Tree | null {
  if (inside && from <= 0 && to >= tree.length) return tree;
  if (!inside && from == 0 && tree.type == lang.topNode) inside = true;
  for (let i = tree.children.length - 1; i >= 0; i--) {
    const pos = tree.positions[i]!, child = tree.children[i];
    let inner: Tree | null;
    if (pos < to && child instanceof Tree) {
      if (!(inner = cutTree(lang, child, from - pos, to - pos, inside))) break;
      return !inside
        ? inner
        : new Tree(tree.type, tree.children.slice(0, i).concat(inner), tree.positions.slice(0, i + 1), pos + inner.length);
    }
  }
  return null;
}

function findStartInFragments<State>(
  lang: StreamLanguage<State>,
  fragments: readonly TreeFragment[],
  startPos: number,
  endPos: number,
  editorState?: EditorState,
): { state: State; tree: Tree } {
  for (const f of fragments) {
    const from = f.from + (f.openStart ? 25 : 0), to = f.to - (f.openEnd ? 25 : 0);
    const found = from <= startPos && to > startPos && findState(lang, f.tree, 0 - f.offset, startPos, to);
    let tree: Tree | null;
    if (found && found.pos <= endPos && (tree = cutTree(lang, f.tree, startPos + f.offset, found.pos + f.offset, false)))
      return { state: found.state, tree };
  }
  return { state: lang.streamParser.startState(editorState ? getIndentUnit(editorState) : 4), tree: Tree.empty };
}

interface LineToken {
  id: number;
  from: number;
  to: number;
}

class Parse<State> implements PartialParse {
  state: State;
  parsedPos: number;
  stoppedAt: number | null = null;
  chunks: Tree[] = [];
  chunkPos: number[] = [];
  chunkStart: number;
  chunk: number[] = [];
  chunkReused: undefined | Tree[] = undefined;
  /** Furthest position a look-ahead read in the current chunk. */
  chunkPeekEnd = 0;
  rangeIndex = 0;
  to: number;

  constructor(
    readonly lang: StreamLanguage<State>,
    readonly input: Input,
    readonly fragments: readonly TreeFragment[],
    readonly ranges: readonly { from: number; to: number }[],
  ) {
    this.to = ranges[ranges.length - 1]!.to;
    const context = ParseContext.get(), from = ranges[0]!.from;
    const { state, tree } = findStartInFragments(lang, fragments, from, this.to, context?.state);
    this.state = state;
    this.parsedPos = this.chunkStart = from + tree.length;
    for (let i = 0; i < tree.children.length; i++) {
      this.chunks.push(tree.children[i] as Tree);
      this.chunkPos.push(tree.positions[i]!);
    }
    if (
      context &&
      this.parsedPos < context.viewport.from - C.MaxDistanceBeforeViewport &&
      ranges.some((r) => r.from <= context.viewport.from && r.to >= context.viewport.from)
    ) {
      this.state = this.lang.streamParser.startState(getIndentUnit(context.state));
      context.skipUntilInView(this.parsedPos, context.viewport.from);
      this.parsedPos = context.viewport.from;
    }
    this.moveRangeIndex();
  }

  advance(): Tree | null {
    const context = ParseContext.get();
    const parseEnd = this.stoppedAt == null ? this.to : Math.min(this.to, this.stoppedAt);
    let end = Math.min(parseEnd, this.chunkStart + C.ChunkSize);
    if (context) end = Math.min(end, context.viewport.to);
    let more = false, extra = 0;
    while (this.parsedPos < end || (more && this.parsedPos < parseEnd && extra++ < C.MaxParseNext)) more = this.parseLine(context);
    if (this.chunkStart < this.parsedPos) this.finishChunk();
    if (this.parsedPos >= parseEnd) return this.finish();
    if (context && this.parsedPos >= context.viewport.to) {
      context.skipUntilInView(this.parsedPos, parseEnd);
      return this.finish();
    }
    return null;
  }

  stopAt(pos: number): void {
    this.stoppedAt = pos;
  }

  lineAfter(pos: number): string {
    let chunk = this.input.chunk(pos);
    if (!this.input.lineChunks) {
      const eol = chunk.indexOf('\n');
      if (eol > -1) chunk = chunk.slice(0, eol);
    } else if (chunk == '\n') {
      chunk = '';
    }
    return pos + chunk.length <= this.to ? chunk : chunk.slice(0, this.to - pos);
  }

  nextLine(): { line: string; end: number } {
    const from = this.parsedPos;
    let line = this.lineAfter(from), end = from + line.length;
    for (let index = this.rangeIndex; ; ) {
      const rangeEnd = this.ranges[index]!.to;
      if (rangeEnd >= end) break;
      line = line.slice(0, rangeEnd - (end - line.length));
      index++;
      if (index == this.ranges.length) break;
      const rangeStart = this.ranges[index]!.from;
      const after = this.lineAfter(rangeStart);
      line += after;
      end = rangeStart + after.length;
    }
    return { line, end };
  }

  /** Text of the n-th line after the one ending at `end` (gaps between ranges are not skipped). */
  peekLine(end: number, n: number): string {
    let pos = end;
    for (let i = 0; i < n; i++) {
      if (pos >= this.to) {
        this.chunkPeekEnd = Math.max(this.chunkPeekEnd, this.to + 1);
        return '';
      }
      pos++; // the line break
      const text = this.lineAfter(pos);
      if (i == n - 1) {
        this.chunkPeekEnd = Math.max(this.chunkPeekEnd, pos + text.length + 1);
        return text;
      }
      pos += text.length;
    }
    return '';
  }

  skipGapsTo(pos: number, offset: number, side: -1 | 1): number {
    for (;;) {
      const end = this.ranges[this.rangeIndex]!.to, offPos = pos + offset;
      if (side > 0 ? end > offPos : end >= offPos) break;
      const start = this.ranges[++this.rangeIndex]!.from;
      offset += start - end;
    }
    return offset;
  }

  moveRangeIndex(): void {
    while (this.ranges[this.rangeIndex]!.to < this.parsedPos) this.rangeIndex++;
  }

  /** Returns whether the mode asked to keep parsing with the next line (`line-parse-next`). */
  parseLine(context: ParseContext | null): boolean {
    const { line, end } = this.nextLine(), { streamParser } = this.lang;
    const lineStart = this.parsedPos;
    const stream = new StringStream(
      line,
      context ? context.state.tabSize : 4,
      context ? getIndentUnit(context.state) : 2,
      (n) => this.peekLine(end, n),
    );
    const lineClasses: string[] = [];
    const tokens: LineToken[] = [];
    if (stream.eol()) {
      splitStyle(streamParser.blankLine(this.state, stream.indentUnit), lineClasses);
    } else {
      let last: LineToken | null = null;
      while (!stream.eol()) {
        const style = readToken(streamParser.token, stream, this.state);
        const cls = splitStyle(style, lineClasses);
        if (cls) {
          const id = internType(cls, false), from = lineStart + stream.start, to = lineStart + stream.pos;
          if (last && last.id == id && last.to == from) last.to = to;
          else tokens.push((last = { id, from, to }));
        }
        if (stream.start > C.MaxLineLength) break;
      }
    }
    let parseNext = false;
    const flag = lineClasses.indexOf('parse-next');
    if (flag > -1) {
      lineClasses.splice(flag, 1);
      parseNext = true;
    }
    this.emitLine(tokens, lineClasses, lineStart, end);
    this.parsedPos = end;
    this.moveRangeIndex();
    if (this.parsedPos < this.to) this.parsedPos++;
    return parseNext;
  }

  emitLine(tokens: LineToken[], lineClasses: string[], lineStart: number, lineEnd: number): void {
    const chunk = this.chunk, multi = this.ranges.length > 1;
    const first = chunk.length;
    let offset = 0;
    for (const token of tokens) {
      let { from, to } = token;
      if (multi) {
        offset = this.skipGapsTo(from, offset, 1);
        from += offset;
        offset = this.skipGapsTo(to, offset, -1);
        to += offset;
      }
      const last = chunk.length - 4;
      // Across-line merging only ever applies to touching ranges, i.e. never across a line break.
      if (this.lang.streamParser.mergeTokens && last >= first && chunk[last] == token.id && chunk[last + 2] == from) chunk[last + 2] = to;
      else chunk.push(token.id, from, to, 4);
    }
    if (lineClasses.length) {
      const id = internType(sortedKey(lineClasses), true);
      // With several input ranges positions are remapped per token; a line node is only emitted for
      // the single-range case, which is the only one the editor uses.
      if (!multi) chunk.push(id, lineStart, lineEnd, 4 + (chunk.length - first));
    }
  }

  finishChunk(): void {
    let tree = Tree.build({
      buffer: this.chunk,
      start: this.chunkStart,
      length: this.parsedPos - this.chunkStart,
      nodeSet,
      topID: 0,
      maxBufferLength: C.ChunkSize,
      reused: this.chunkReused,
    });
    const props: [NodeProp<any>, unknown][] = [[this.lang.stateAfter, this.lang.streamParser.copyState(this.state)]];
    if (this.chunkPeekEnd > this.parsedPos) props.push([this.lang.lookAheadAfter, this.chunkPeekEnd - this.chunkStart]);
    tree = new Tree(tree.type, tree.children, tree.positions, tree.length, props);
    this.chunks.push(tree);
    this.chunkPos.push(this.chunkStart - this.ranges[0]!.from);
    this.chunk = [];
    this.chunkReused = undefined;
    this.chunkPeekEnd = 0;
    this.chunkStart = this.parsedPos;
  }

  finish(): Tree {
    return new Tree(this.lang.topNode, this.chunks, this.chunkPos, this.parsedPos - this.ranges[0]!.from).balance();
  }
}

function readToken<State>(token: (stream: StringStream, state: State) => string | null, stream: StringStream, state: State): string | null {
  stream.start = stream.pos;
  for (let i = 0; i < 10; i++) {
    const result = token(stream, state);
    if (stream.pos > stream.start) return result;
  }
  throw new Error('Stream parser failed to advance stream.');
}

function docID(data: Facet<{ [name: string]: any }>, lang: StreamLanguage<any>): NodeType {
  const type = NodeType.define({
    id: typeArray.length,
    name: 'Document',
    props: [languageDataProp.add(() => data), indentNodeProp.add(() => (cx) => lang.getIndent(cx))],
    top: true,
  });
  typeArray.push(type);
  return type;
}
