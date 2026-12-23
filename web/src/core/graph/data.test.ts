import { describe, expect, it } from 'vitest';
import { buildGraph, type GraphFilters, type GraphSource } from './data';
import { parseQuery } from './query';

const SOURCE: GraphSource = {
  files: [
    { path: 'Home.md', note: true, tags: ['#meta'] },
    { path: 'Projects/Roadmap.md', note: true, tags: ['#project', '#status/active'] },
    { path: 'Projects/Ideas.md', note: true, tags: ['#project'] },
    { path: 'Lonely.md', note: true, tags: [] },
    { path: 'assets/pic.png', note: false, tags: [] },
  ],
  resolvedLinks: {
    'Home.md': { 'Projects/Roadmap.md': 2, 'assets/pic.png': 1 },
    'Projects/Roadmap.md': { 'Projects/Ideas.md': 1, 'Home.md': 1 },
    'Projects/Ideas.md': {},
    'Lonely.md': {},
  },
  unresolvedLinks: { 'Home.md': { 'Unwritten Note': 1 }, 'Projects/Ideas.md': { 'Unwritten Note.md': 1 } },
};

const ALL: GraphFilters = { search: '', showTags: false, showAttachments: false, hideUnresolved: false, showOrphans: true };

function summary(model: ReturnType<typeof buildGraph>): { nodes: string[]; links: string[] } {
  return {
    nodes: model.nodes.map((node) => `${node.type}:${node.id}`).sort(),
    links: model.links.map(([from, to]) => `${model.nodes[from]!.id} -> ${model.nodes[to]!.id}`).sort(),
  };
}

describe('graph search queries', () => {
  const target = { path: 'Projects/Road Map.md', name: 'Road Map.md', tags: ['#Status/Active'] };

  it('needs every word, understands phrases, negation, OR and the operators', () => {
    expect(parseQuery('')).toBeNull();
    expect(parseQuery('   ')).toBeNull();
    expect(parseQuery('road projects')!(target)).toBe(true);
    expect(parseQuery('road missing')!(target)).toBe(false);
    expect(parseQuery('"road map"')!(target)).toBe(true);
    expect(parseQuery('"map road"')!(target)).toBe(false);
    expect(parseQuery('-projects')!(target)).toBe(false);
    expect(parseQuery('road -missing')!(target)).toBe(true);
    expect(parseQuery('missing OR road')!(target)).toBe(true);
    expect(parseQuery('file:projects')!(target)).toBe(false);
    expect(parseQuery('path:projects file:"road map"')!(target)).toBe(true);
    expect(parseQuery('tag:#status')!(target)).toBe(true);
    expect(parseQuery('tag:status/active')!(target)).toBe(true);
    expect(parseQuery('#status/active')!(target)).toBe(true);
    expect(parseQuery('tag:#stat')!(target)).toBe(false);
    expect(parseQuery('-tag:#status')!(target)).toBe(false);
  });
});

describe('building the graph', () => {
  it('shows notes, their links and unresolved notes; attachments and tags only on request', () => {
    expect(summary(buildGraph(SOURCE, ALL))).toEqual({
      nodes: ['note:Home.md', 'note:Lonely.md', 'note:Projects/Ideas.md', 'note:Projects/Roadmap.md', 'unresolved:Unwritten Note'],
      links: ['Home.md -> Projects/Roadmap.md', 'Home.md -> Unwritten Note', 'Projects/Ideas.md -> Unwritten Note', 'Projects/Roadmap.md -> Home.md', 'Projects/Roadmap.md -> Projects/Ideas.md'],
    });
    const full = summary(buildGraph(SOURCE, { ...ALL, showAttachments: true, showTags: true }));
    expect(full.nodes).toContain('attachment:assets/pic.png');
    expect(full.nodes).toContain('tag:#project');
    expect(full.links).toContain('Home.md -> assets/pic.png');
    expect(full.links).toContain('Projects/Ideas.md -> #project');
  });

  it('labels notes by name, weighs nodes by their links', () => {
    const model = buildGraph(SOURCE, ALL);
    const home = model.nodes.find((node) => node.id === 'Home.md')!;
    expect(home.label).toBe('Home');
    expect(home.weight).toBe(3);
    expect(model.nodes.find((node) => node.id === 'Lonely.md')!.weight).toBe(0);
  });

  it('applies "existing files only", orphans and the search', () => {
    expect(summary(buildGraph(SOURCE, { ...ALL, hideUnresolved: true })).nodes).not.toContain('unresolved:Unwritten Note');
    expect(summary(buildGraph(SOURCE, { ...ALL, showOrphans: false })).nodes).not.toContain('note:Lonely.md');
    expect(summary(buildGraph(SOURCE, { ...ALL, search: 'path:Projects' }))).toEqual({
      nodes: ['note:Projects/Ideas.md', 'note:Projects/Roadmap.md', 'unresolved:Unwritten Note'],
      links: ['Projects/Ideas.md -> Unwritten Note', 'Projects/Roadmap.md -> Projects/Ideas.md'],
    });
    expect(summary(buildGraph(SOURCE, { ...ALL, search: 'tag:#project -ideas', hideUnresolved: true })).nodes).toEqual(['note:Projects/Roadmap.md']);
  });

  it('builds the local graph by depth and direction', () => {
    const local = { path: 'Projects/Ideas.md', depth: 1, backlinks: true, forelinks: true, interlinks: false };
    const one = buildGraph(SOURCE, ALL, local);
    expect(summary(one).nodes).toEqual(['note:Projects/Ideas.md', 'note:Projects/Roadmap.md', 'unresolved:Unwritten Note']);
    expect(one.nodes.find((node) => node.focused)!.id).toBe('Projects/Ideas.md');
    expect(summary(buildGraph(SOURCE, ALL, { ...local, backlinks: false })).nodes).toEqual(['note:Projects/Ideas.md', 'unresolved:Unwritten Note']);
    expect(summary(buildGraph(SOURCE, ALL, { ...local, depth: 2 })).nodes).toContain('note:Home.md');
    // A triangle: B and C are both one link from A, and linked to each other.
    const triangle: GraphSource = {
      files: ['A.md', 'B.md', 'C.md'].map((path) => ({ path, note: true, tags: [] })),
      resolvedLinks: { 'A.md': { 'B.md': 1, 'C.md': 1 }, 'B.md': { 'C.md': 1 }, 'C.md': {} },
      unresolvedLinks: {},
    };
    const scope = { path: 'A.md', depth: 1, backlinks: true, forelinks: true, interlinks: false };
    expect(summary(buildGraph(triangle, ALL, scope)).links).toEqual(['A.md -> B.md', 'A.md -> C.md']);
    expect(summary(buildGraph(triangle, ALL, { ...scope, interlinks: true })).links).toEqual(['A.md -> B.md', 'A.md -> C.md', 'B.md -> C.md']);
    // The note itself stays even when it has no links or the search would hide it.
    expect(summary(buildGraph(SOURCE, { ...ALL, showOrphans: false, search: 'nothing' }, { ...local, path: 'Lonely.md' })).nodes).toEqual(['note:Lonely.md']);
  });

  it('handles thousands of notes quickly', () => {
    const files = Array.from({ length: 5000 }, (_unused, i) => ({ path: `Notes/N${i}.md`, note: true, tags: [`#t${i % 20}`] }));
    const resolvedLinks: Record<string, Record<string, number>> = {};
    for (let i = 0; i < 5000; i++) resolvedLinks[`Notes/N${i}.md`] = { [`Notes/N${(i * 7 + 1) % 5000}.md`]: 1, [`Notes/N${(i * 13 + 5) % 5000}.md`]: 1 };
    const started = performance.now();
    const model = buildGraph({ files, resolvedLinks, unresolvedLinks: {} }, { ...ALL, showTags: true });
    expect(model.nodes).toHaveLength(5020);
    expect(model.links.length).toBeGreaterThan(14000);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
