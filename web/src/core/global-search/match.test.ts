import type { CachedMetadata } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { foldText } from '@shared/text/fold.ts';
import { matchFile, prejudge, type ContentOracle, type SearchFile, type Verdict } from './match';
import { parseQuery } from './query';

const NOTE = `---
status: Draft
rating: 4
aliases: []
tags: [project]
---
# Recipes

Mix the Flour with water.
Add salt later. #cooking/bread

## Tasks

- [ ] call the baker
- [x] pay the invoice
- plain item with flour
`;

function offsetOf(needle: string, from = 0): number {
  return NOTE.indexOf(needle, from);
}

function pos(start: number, end: number) {
  return { start: { line: 0, col: 0, offset: start }, end: { line: 0, col: 0, offset: end } };
}

const CACHE: CachedMetadata = {
  frontmatter: { status: 'Draft', rating: 4, aliases: [], tags: ['project'], position: pos(0, 10) } as never,
  headings: [
    { heading: 'Recipes', level: 1, position: pos(offsetOf('# Recipes'), offsetOf('# Recipes') + 9) },
    { heading: 'Tasks', level: 2, position: pos(offsetOf('## Tasks'), offsetOf('## Tasks') + 8) },
  ],
  tags: [{ tag: '#cooking/bread', position: pos(offsetOf('#cooking/bread'), offsetOf('#cooking/bread') + 14) }],
  sections: [
    { type: 'yaml', position: pos(0, offsetOf('# Recipes') - 1) },
    { type: 'heading', position: pos(offsetOf('# Recipes'), offsetOf('# Recipes') + 9) },
    { type: 'paragraph', position: pos(offsetOf('Mix the'), offsetOf('## Tasks') - 2) },
    { type: 'heading', position: pos(offsetOf('## Tasks'), offsetOf('## Tasks') + 8) },
    { type: 'list', position: pos(offsetOf('- [ ]'), NOTE.length - 1) },
  ],
  listItems: [
    { task: ' ', parent: -1, position: pos(offsetOf('- [ ]'), offsetOf('- [x]') - 1) },
    { task: 'x', parent: -1, position: pos(offsetOf('- [x]'), offsetOf('- plain') - 1) },
    { parent: -1, position: pos(offsetOf('- plain'), NOTE.length - 1) },
  ] as never,
};

const FILE: SearchFile = { path: 'Kitchen/Bread recipes.md', name: 'Bread recipes.md', searchable: true, cache: CACHE };
const IMAGE: SearchFile = { path: 'Kitchen/bread.jpg', name: 'bread.jpg', searchable: false, cache: null };

function run(query: string, file: SearchFile = FILE, text: string = NOTE, sensitive = false) {
  const { node } = parseQuery(query);
  if (!node) throw new Error(`empty query: ${query}`);
  return matchFile(node, file, file.searchable ? text : '', sensitive);
}

const hits = (query: string, sensitive = false): boolean => run(query, FILE, NOTE, sensitive) !== null;
const texts = (query: string): string[] => (run(query)?.content ?? []).map(([start, end]) => NOTE.slice(start, end));

describe('matchFile', () => {
  it('finds words anywhere in the content, ignoring case and diacritics', () => {
    expect(texts('flour')).toEqual(['Flour', 'flour']);
    expect(hits('FLOUR water')).toBe(true);
    expect(hits('flour sugar')).toBe(false);
    expect(run('ogrenci', FILE, 'Öğrenci listesi')?.content).toEqual([[0, 7]]);
  });

  it('finds a phrase only as written', () => {
    expect(hits('"flour with"')).toBe(true);
    expect(hits('"water flour"')).toBe(false);
  });

  it('accepts a word that is only in the path of a note, and marks the part in the name', () => {
    const match = run('recipes kitchen', FILE, 'nothing relevant');
    expect(match).toEqual({ content: [], name: [[6, 13]] });
  });

  it('does not find other files by bare words, only by file: and path:', () => {
    expect(run('bread', IMAGE)).toBeNull();
    expect(run('file:.jpg', IMAGE)).toEqual({ content: [], name: [[5, 9]] });
    expect(run('path:kitchen', IMAGE)).toEqual({ content: [], name: [] });
    expect(run('file:kitchen', IMAGE)).toBeNull();
  });

  it('combines OR, groups and negation', () => {
    expect(hits('sugar OR salt')).toBe(true);
    expect(hits('flour (sugar OR salt)')).toBe(true);
    expect(hits('flour -salt')).toBe(false);
    expect(hits('flour -sugar')).toBe(true);
    expect(hits('-(sugar honey)')).toBe(true);
    expect(texts('sugar OR salt')).toEqual(['salt']);
  });

  it('honours the case switch and the two case operators', () => {
    expect(hits('flour', true)).toBe(true);
    expect(hits('FLOUR', true)).toBe(false);
    expect(hits('match-case:Flour')).toBe(true);
    expect(hits('match-case:FLOUR')).toBe(false);
    expect(run('ignore-case:FLOUR', FILE, NOTE, true)).not.toBeNull();
  });

  it('limits content: to the content', () => {
    expect(run('content:recipes', FILE, 'no such word')).toBeNull();
    expect(hits('content:recipes')).toBe(true);
  });

  it('requires line: terms on one line', () => {
    expect(hits('line:(mix water)')).toBe(true);
    expect(hits('line:(mix salt)')).toBe(false);
    expect(hits('-line:(mix salt)')).toBe(true);
    expect(texts('line:(mix water)')).toEqual(['Mix', 'water']);
  });

  it('requires block: terms in one block and section: terms under one heading', () => {
    expect(hits('block:(mix salt)')).toBe(true);
    expect(hits('block:(mix baker)')).toBe(false);
    expect(hits('section:(mix salt)')).toBe(true);
    expect(hits('section:(salt baker)')).toBe(false);
    expect(hits('section:(baker invoice)')).toBe(true);
  });

  it('looks into tasks, open or done', () => {
    expect(hits('task:baker')).toBe(true);
    expect(hits('task:(baker OR invoice)')).toBe(true);
    expect(hits('task:flour')).toBe(false);
    expect(hits('task-todo:baker')).toBe(true);
    expect(hits('task-todo:invoice')).toBe(false);
    expect(hits('task-done:invoice')).toBe(true);
    expect(hits('task-done:baker')).toBe(false);
  });

  it('falls back to the text when a file has no metadata', () => {
    const bare: SearchFile = { ...FILE, cache: null };
    expect(run('task-done:invoice', bare)).not.toBeNull();
    expect(run('task-todo:invoice', bare)).toBeNull();
    expect(run('block:(mix salt)', bare)).not.toBeNull();
    expect(run('block:(mix baker)', bare)).toBeNull();
  });

  it('matches tags with their nested tags, inline and in the properties', () => {
    expect(texts('tag:#cooking')).toEqual(['#cooking/bread']);
    expect(hits('tag:cooking/bread')).toBe(true);
    expect(hits('tag:#bread')).toBe(false);
    expect(hits('tag:#cook')).toBe(false);
    expect(hits('tag:#project')).toBe(true);
    expect(hits('tag:#Project')).toBe(true);
  });

  it('filters by property', () => {
    expect(hits('[status]')).toBe(true);
    expect(hits('[missing]')).toBe(false);
    expect(hits('[status:draft]')).toBe(true);
    expect(hits('[status:Dra]')).toBe(true);
    expect(hits('[status:"Dra"]')).toBe(false);
    expect(hits('[status:Draft OR Published]')).toBe(true);
    expect(hits('[status:Published]')).toBe(false);
    expect(hits('[rating:>3]')).toBe(true);
    expect(hits('[rating:<4]')).toBe(false);
    expect(hits('[rating:<=4]')).toBe(true);
    expect(hits('[aliases:null]')).toBe(true);
    expect(hits('[status:null]')).toBe(false);
    expect(hits('[tags:project]')).toBe(true);
    expect(hits('-[status:Draft]')).toBe(false);
  });

  it('runs regular expressions over content, lines and paths', () => {
    expect(texts('/fl[a-z]+r/')).toEqual(['Flour', 'flour']);
    expect(hits('/^Add salt/')).toBe(true);
    expect(hits('line:/^- \\[x\\] pay/')).toBe(true);
    expect(hits('path:/^kitchen\\//')).toBe(true);
    expect(run('/x*/', FILE, 'no hits for an empty match')).toBeNull();
  });

  it('merges overlapping hits', () => {
    expect(run('flour "the flour"')?.content[0]).toEqual([offsetOf('the Flour'), offsetOf('the Flour') + 9]);
  });

  it('keeps a scoped hit inside its segment, in offsets of the whole text', () => {
    const text = 'abcdefghij';
    const cache = { sections: [{ type: 'paragraph', position: pos(0, 5) }, { type: 'paragraph', position: pos(5, 10) }] } as unknown as CachedMetadata;
    const file: SearchFile = { ...FILE, cache };
    expect(run('block:cdefg', file, text)).toBeNull();
    expect(run('block:cde', file, text)?.content).toEqual([[2, 5]]);
    expect(run('block:fgh', file, text)?.content).toEqual([[5, 8]]);
    expect(run('block:(cde OR ghi)', file, text)?.content).toEqual([[2, 5], [6, 9]]);
  });
});

describe('prejudge', () => {
  const oracle = (text: string): ContentOracle => {
    const folded = foldText(text);
    return (needle) => folded.includes(needle);
  };
  const unknown: ContentOracle = () => undefined;
  const judge = (query: string, file: SearchFile = FILE, has: ContentOracle = oracle(NOTE), sensitive = false): Verdict => {
    const { node } = parseQuery(query);
    if (!node) throw new Error('empty');
    return prejudge(node, file, has, sensitive);
  };

  it('decides plain word queries from the first pass alone', () => {
    expect(judge('flour water')).toBe('yes');
    expect(judge('flour sugar')).toBe('no');
    expect(judge('sugar OR salt')).toBe('yes');
    expect(judge('flour -salt')).toBe('no');
    expect(judge('-sugar')).toBe('yes');
  });

  it('accepts a path hit without asking about the content', () => {
    expect(judge('kitchen', FILE, () => false)).toBe('yes');
    expect(judge('bread', IMAGE)).toBe('no');
  });

  it('decides operators that need no text', () => {
    expect(judge('tag:#cooking [status:Draft] file:bread')).toBe('yes');
    expect(judge('tag:#nope')).toBe('no');
    expect(judge('file:.jpg', IMAGE)).toBe('yes');
  });

  it('leaves to the text what only the text can tell', () => {
    expect(judge('/fl.ur/')).toBe('maybe');
    expect(judge('line:(mix water)')).toBe('maybe');
    expect(judge('line:(mix sugar)')).toBe('no');
    expect(judge('-line:(mix sugar)')).toBe('yes');
    expect(judge('line:(-sugar)')).toBe('maybe');
    expect(judge('task:(baker OR sugar)')).toBe('maybe');
    expect(judge('task:(honey OR sugar)')).toBe('no');
    expect(judge('flour', FILE, oracle(NOTE), true)).toBe('maybe');
    expect(judge('sugar', FILE, oracle(NOTE), true)).toBe('no');
    expect(judge('flour', FILE, unknown)).toBe('maybe');
  });

  it('never rules out a file the exact matcher accepts', () => {
    const queries = [
      'flour', 'FLOUR water', '"flour with"', 'sugar OR salt', 'flour -sugar', '-(sugar honey)', 'line:(mix water)', '-line:(mix salt)',
      'block:(mix salt)', 'section:(baker invoice)', 'task:baker', 'task-done:invoice', 'tag:#cooking', '[status:Draft]', '/fl[a-z]+r/',
      'content:recipes', 'recipes kitchen', 'match-case:Flour', 'line:(-sugar)', 'flour (sugar OR salt)', '-task:flour',
    ];
    for (const query of queries) {
      for (const sensitive of [false, true]) {
        const exact = run(query, FILE, NOTE, sensitive) !== null;
        const verdict = judge(query, FILE, oracle(NOTE), sensitive);
        if (exact) expect(verdict, query).not.toBe('no');
        else expect(verdict, query).not.toBe('yes');
      }
    }
  });
});

describe('a 5,000-note vault', () => {
  it('is judged from the first pass in a fraction of a second', () => {
    const files: SearchFile[] = Array.from({ length: 5000 }, (_, index) => ({
      path: `Folder ${index % 40}/Sub ${index % 7}/Meeting notes ${index}.md`,
      name: `Meeting notes ${index}.md`,
      searchable: true,
      cache: index % 3 === 0 ? CACHE : null,
    }));
    const { node } = parseQuery('budget (review OR plan) -draft tag:#cooking');
    const has: ContentOracle = (needle) => needle !== 'draft';
    const started = performance.now();
    let kept = 0;
    for (const file of files) if (prejudge(node!, file, has, false) !== 'no') kept++;
    const elapsed = performance.now() - started;
    expect(kept).toBe(Math.ceil(5000 / 3));
    console.log(`[search] first-pass verdicts for 5,000 files: ${elapsed.toFixed(1)} ms`);
    // Generous on purpose: the machine running the suite is shared. The log line has the real figure.
    expect(elapsed).toBeLessThan(1000);
  });

  it('matches the text of a screenful of notes in a few milliseconds', () => {
    const text = Array.from({ length: 200 }, (_, index) => `Line ${index} of the meeting about the budget review and the plan.`).join('\n');
    const { node } = parseQuery('budget (review OR plan) -draft');
    const started = performance.now();
    let hits = 0;
    for (let index = 0; index < 40; index++) hits += matchFile(node!, { ...FILE, cache: null }, text, false)?.content.length ?? 0;
    expect(hits).toBe(40 * 600);
    const elapsed = performance.now() - started;
    console.log(`[search] exact matching of 40 notes of 200 lines: ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(1000);
  });

  // Each line, block or task is searched on its own: work proportional to the note, not to its
  // length times its number of lines.
  it('matches line:, block: and task: in a long note in time proportional to the note', () => {
    const lines = Array.from({ length: 8_000 }, (_, index) => (index % 6 === 5 ? '' : `- [ ] Line ${index} of a long journal with ordinary words and no particular term in it.`));
    lines[lines.length - 2] = '- [ ] the deadline is near';
    const text = lines.join('\n');
    const bare: SearchFile = { ...FILE, cache: null };
    const started = performance.now();
    for (const query of ['line:(deadline)', 'block:(deadline)', 'task:(deadline)']) {
      const { node } = parseQuery(query);
      expect(matchFile(node!, bare, text, false)?.content, query).toEqual([[text.indexOf('deadline'), text.indexOf('deadline') + 8]]);
    }
    const elapsed = performance.now() - started;
    console.log(`[search] line:, block: and task: over a note of ${lines.length} lines: ${elapsed.toFixed(1)} ms`);
    // Generous on purpose: the machine running the suite is shared. Before the fix this took seconds.
    expect(elapsed).toBeLessThan(1000);
  }, 120_000);
});
