// The search query language: words, "phrases", OR, -negation, (groups), operators (`file:`,
// `path:`, `content:`, `line:`, `block:`, `section:`, `task:`, `task-todo:`, `task-done:`, `tag:`,
// `match-case:`, `ignore-case:`), property filters (`[key]`, `[key:value]`) and /regular
// expressions/. Written from the public help page of the reference app. Pure: no DOM, no app.
import { foldText } from '@shared/text/fold.ts';

export type Scope = 'file' | 'path' | 'content' | 'line' | 'block' | 'section' | 'task' | 'task-todo' | 'task-done';

export type QueryNode =
  | { type: 'and'; children: QueryNode[] }
  | { type: 'or'; children: QueryNode[] }
  | { type: 'not'; child: QueryNode }
  /** A word or a quoted phrase. `folded` is what a case-insensitive comparison looks for. */
  | { type: 'text'; text: string; folded: string; phrase: boolean }
  | { type: 'regex'; source: string; sensitive: RegExp; insensitive: RegExp }
  | { type: 'scope'; scope: Scope; child: QueryNode }
  | { type: 'case'; sensitive: boolean; child: QueryNode }
  | { type: 'tag'; child: QueryNode }
  /** `[key]` (value `null`) or `[key:value]`. */
  | { type: 'property'; key: QueryNode; value: QueryNode | null }
  /** `null` as a property value: the property is there and empty. */
  | { type: 'null' }
  /** `<5`, `>=3` as a property value. */
  | { type: 'compare'; op: '<' | '>' | '<=' | '>='; value: number };

export interface ParsedQuery {
  /** `null` when the query says nothing (empty, or only operators without an argument). */
  node: QueryNode | null;
  /** Problems to tell the user about; the rest of the query still runs. */
  errors: QueryError[];
}

export type QueryError = { kind: 'regex'; source: string } | { kind: 'unclosed'; what: 'quote' | 'group' | 'property' };

const SCOPES = new Set<string>(['file', 'path', 'content', 'line', 'block', 'section', 'task', 'task-todo', 'task-done']);
const OPERATOR = /^(file|path|content|line|block|section|task-todo|task-done|task|tag|match-case|ignore-case):/;
const COMPARISON = /^(<=|>=|<|>)(-?\d+(?:\.\d+)?)$/;

function text(value: string, phrase: boolean): QueryNode {
  return { type: 'text', text: value, folded: foldText(value), phrase };
}

function all(children: QueryNode[]): QueryNode | null {
  if (children.length === 0) return null;
  return children.length === 1 ? (children[0] as QueryNode) : { type: 'and', children };
}

class Parser {
  private readonly src: string;
  private pos = 0;
  readonly errors: QueryError[] = [];

  constructor(src: string) {
    this.src = src;
  }

  /**
   * `closers`: characters that end this (sub)query. `inProperty` changes what a bare word means
   * (`null`, `<5`) and makes `:` a separator.
   */
  parseQuery(closers: string, inProperty: boolean): QueryNode | null {
    const alternatives: QueryNode[][] = [[]];
    for (;;) {
      this.skipSpace();
      if (this.pos >= this.src.length || closers.includes(this.src.charAt(this.pos))) break;
      if (this.atKeywordOr(closers)) {
        this.pos += 2;
        alternatives.push([]);
        continue;
      }
      const before = this.pos;
      const node = this.parseUnary(closers, inProperty);
      if (node) (alternatives[alternatives.length - 1] as QueryNode[]).push(node);
      // A character nothing consumed (a stray closer of an outer level) is skipped, never looped on.
      if (this.pos === before) this.pos++;
    }
    const groups = alternatives.map(all).filter((node): node is QueryNode => node !== null);
    if (groups.length === 0) return null;
    return groups.length === 1 ? (groups[0] as QueryNode) : { type: 'or', children: groups };
  }

  private skipSpace(): void {
    while (this.pos < this.src.length && /\s/.test(this.src.charAt(this.pos))) this.pos++;
  }

  private atKeywordOr(closers: string): boolean {
    if (!this.src.startsWith('OR', this.pos)) return false;
    const next = this.src.charAt(this.pos + 2);
    return next === '' || /\s/.test(next) || next === '(' || closers.includes(next);
  }

  private parseUnary(closers: string, inProperty: boolean): QueryNode | null {
    const next = this.src.charAt(this.pos + 1);
    if (this.src.charAt(this.pos) === '-' && next !== '' && !/\s/.test(next) && !closers.includes(next)) {
      this.pos++;
      const child = this.parseUnary(closers, inProperty);
      return child ? { type: 'not', child } : null;
    }
    return this.parsePrimary(closers, inProperty);
  }

  private parsePrimary(closers: string, inProperty: boolean): QueryNode | null {
    const ch = this.src.charAt(this.pos);
    if (ch === '(') {
      this.pos++;
      const node = this.parseQuery(inProperty ? ')]' : ')', inProperty);
      if (this.src.charAt(this.pos) === ')') this.pos++;
      else this.errors.push({ kind: 'unclosed', what: 'group' });
      return node;
    }
    if (ch === '"') return this.parsePhrase();
    if (ch === '/') {
      const regex = this.parseRegex(closers);
      if (regex !== undefined) return regex;
    }
    if (ch === '[' && !inProperty) return this.parseProperty();

    const rest = this.src.slice(this.pos);
    const operator = inProperty ? null : OPERATOR.exec(rest);
    if (operator) {
      this.pos += operator[0].length;
      const name = operator[1] as string;
      const after = this.src.charAt(this.pos);
      // An operator still being typed (`tag:` and nothing yet) says nothing.
      if (after === '' || /\s/.test(after) || closers.includes(after)) return null;
      const child = this.parsePrimary(closers, false);
      if (!child) return null;
      if (name === 'match-case') return { type: 'case', sensitive: true, child };
      if (name === 'ignore-case') return { type: 'case', sensitive: false, child };
      if (name === 'tag') return { type: 'tag', child };
      return SCOPES.has(name) ? { type: 'scope', scope: name as Scope, child } : null;
    }
    return this.parseWord(closers, inProperty);
  }

  private parsePhrase(): QueryNode | null {
    this.pos++;
    let value = '';
    let closed = false;
    while (this.pos < this.src.length) {
      const ch = this.src.charAt(this.pos++);
      if (ch === '\\' && this.pos < this.src.length && (this.src.charAt(this.pos) === '"' || this.src.charAt(this.pos) === '\\')) {
        value += this.src.charAt(this.pos++);
      } else if (ch === '"') {
        closed = true;
        break;
      } else {
        value += ch;
      }
    }
    // A phrase still being typed already searches for what is there.
    if (!closed) this.errors.push({ kind: 'unclosed', what: 'quote' });
    return value === '' ? null : text(value, true);
  }

  /** `undefined`: this is not a regular expression after all (a word that starts with a slash). */
  private parseRegex(closers: string): QueryNode | null | undefined {
    let end = this.pos + 1;
    for (; end < this.src.length; end++) {
      const ch = this.src.charAt(end);
      if (ch === '\\') end++;
      else if (ch === '/') break;
    }
    if (end >= this.src.length || end === this.pos + 1) return undefined;
    const after = this.src.charAt(end + 1);
    if (after !== '' && !/\s/.test(after) && !closers.includes(after) && after !== ')') return undefined;
    const source = this.src.slice(this.pos + 1, end);
    this.pos = end + 1;
    try {
      return { type: 'regex', source, sensitive: new RegExp(source, 'gm'), insensitive: new RegExp(source, 'gim') };
    } catch {
      this.errors.push({ kind: 'regex', source });
      return null;
    }
  }

  private parseProperty(): QueryNode | null {
    this.pos++;
    const key = this.parseQuery(':]', true);
    let value: QueryNode | null = null;
    if (this.src.charAt(this.pos) === ':') {
      this.pos++;
      value = this.parseQuery(']', true);
    }
    if (this.src.charAt(this.pos) === ']') this.pos++;
    else this.errors.push({ kind: 'unclosed', what: 'property' });
    return key ? { type: 'property', key, value } : null;
  }

  private parseWord(closers: string, inProperty: boolean): QueryNode | null {
    const start = this.pos;
    while (this.pos < this.src.length) {
      const ch = this.src.charAt(this.pos);
      if (/\s/.test(ch) || closers.includes(ch)) break;
      this.pos++;
    }
    const word = this.src.slice(start, this.pos);
    if (word === '') return null;
    if (inProperty) {
      if (word === 'null') return { type: 'null' };
      const comparison = COMPARISON.exec(word);
      if (comparison) return { type: 'compare', op: comparison[1] as '<' | '>' | '<=' | '>=', value: Number(comparison[2]) };
    }
    return text(word, false);
  }
}

export function parseQuery(query: string): ParsedQuery {
  const parser = new Parser(query);
  const node = parser.parseQuery('', false);
  return { node, errors: parser.errors };
}

/**
 * The folded texts whose presence in a file's content the first pass can check: every word and
 * phrase outside `file:`, `path:`, `tag:` and property filters. At most `max`, most selective
 * (longest) first.
 */
export function contentLiterals(node: QueryNode | null, max: number): string[] {
  const found = new Set<string>();
  const walk = (current: QueryNode): void => {
    switch (current.type) {
      case 'text':
        if (current.folded.trim() !== '') found.add(current.folded);
        break;
      case 'and':
      case 'or':
        current.children.forEach(walk);
        break;
      case 'not':
      case 'case':
        walk(current.child);
        break;
      case 'scope':
        if (current.scope !== 'file' && current.scope !== 'path') walk(current.child);
        break;
      default:
        break;
    }
  };
  if (node) walk(node);
  return [...found].sort((a, b) => b.length - a.length).slice(0, max);
}

/** Whether evaluating the query can need a file's text at all. */
export function needsContent(node: QueryNode | null): boolean {
  if (!node) return false;
  switch (node.type) {
    case 'text':
    case 'regex':
      return true;
    case 'and':
    case 'or':
      return node.children.some(needsContent);
    case 'not':
    case 'case':
      return needsContent(node.child);
    case 'scope':
      return node.scope !== 'file' && node.scope !== 'path';
    default:
      return false;
  }
}
