// The small query language of the graph's search field and colour groups: words (all must match),
// "quoted phrases", `-negation`, `OR`, and the operators `path:`, `file:` and `tag:`. A bare word
// is looked for in the note's path; `#tag` is the same as `tag:#tag`. Note text is not searched.

export interface QueryTarget {
  /** Vault path, or the label of a node that is not a file. */
  path: string;
  /** File name without folders. */
  name: string;
  /** Tags with the leading `#`, any case. */
  tags: string[];
}

export type Matcher = (target: QueryTarget) => boolean;

interface Term {
  negate: boolean;
  field: 'any' | 'path' | 'file' | 'tag';
  text: string;
}

function tokenize(query: string): string[] {
  const tokens: string[] = [];
  const pattern = /(-?(?:[a-z]+:)?"[^"]*"?)|(\S+)/gi;
  for (let match = pattern.exec(query); match; match = pattern.exec(query)) tokens.push(match[0]);
  return tokens;
}

function parseTerm(token: string): Term | null {
  let rest = token;
  const negate = rest.startsWith('-') && rest.length > 1;
  if (negate) rest = rest.slice(1);
  let field: Term['field'] = 'any';
  const operator = /^(path|file|tag):/i.exec(rest);
  if (operator) {
    field = (operator[1] as string).toLowerCase() as Term['field'];
    rest = rest.slice(operator[0].length);
  }
  rest = rest.replace(/^"|"$/g, '');
  if (field === 'any' && rest.startsWith('#') && rest.length > 1) field = 'tag';
  if (rest === '') return null;
  return { negate, field, text: rest.toLowerCase() };
}

/** Whether `tag` is `wanted` or nested below it (`#a/b` matches `tag:#a`). */
function tagMatches(tag: string, wanted: string): boolean {
  const have = tag.toLowerCase().replace(/^#/, '');
  const want = wanted.replace(/^#/, '');
  return have === want || have.startsWith(`${want}/`);
}

function matchTerm(term: Term, target: QueryTarget): boolean {
  let hit: boolean;
  if (term.field === 'tag') hit = target.tags.some((tag) => tagMatches(tag, term.text));
  else if (term.field === 'file') hit = target.name.toLowerCase().includes(term.text);
  else hit = target.path.toLowerCase().includes(term.text);
  return term.negate ? !hit : hit;
}

/** A matcher for `query`, or `null` when the query is empty (which filters nothing and colours nothing). */
export function parseQuery(query: string): Matcher | null {
  // Alternatives separated by `OR`; inside one alternative every term has to match.
  const alternatives: Term[][] = [[]];
  for (const token of tokenize(query)) {
    if (token === 'OR') {
      alternatives.push([]);
      continue;
    }
    const term = parseTerm(token);
    if (term) (alternatives[alternatives.length - 1] as Term[]).push(term);
  }
  const groups = alternatives.filter((terms) => terms.length > 0);
  if (groups.length === 0) return null;
  return (target) => groups.some((terms) => terms.every((term) => matchTerm(term, target)));
}
