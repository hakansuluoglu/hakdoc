import { describe, expect, it } from 'vitest';
import { existingFilePath, pathToCreate, rank, rankEmpty, rankHeadings, splitHeadingQuery, type Candidate, type HeadingCandidate } from './rank';

function file(path: string, extra: Partial<Candidate> = {}): Candidate {
  const text = path.endsWith('.md') ? path.slice(0, -3) : path;
  return { kind: 'file', path, text, nameStart: text.lastIndexOf('/') + 1, mtime: 0, ...extra };
}

function alias(path: string, text: string): Candidate {
  return { kind: 'alias', path, text, nameStart: 0, mtime: 0 };
}

function unresolved(text: string): Candidate {
  return { kind: 'unresolved', path: text, text, nameStart: text.lastIndexOf('/') + 1, mtime: 0 };
}

const texts = (ranked: Array<{ candidate: Candidate }>): string[] => ranked.map((entry) => entry.candidate.text);

describe('rankEmpty', () => {
  it('lists recently opened files in order, then the rest newest first', () => {
    const list = [
      file('Old.md', { mtime: 1 }),
      file('New.md', { mtime: 9 }),
      file('Second.md', { recency: 1, mtime: 2 }),
      file('First.md', { recency: 0, mtime: 3 }),
      file('Current.md', { recency: -1 }),
      alias('Old.md', 'Ancient'),
      unresolved('Missing'),
    ];
    expect(texts(rankEmpty(list, 10))).toEqual(['Current', 'First', 'Second', 'New', 'Old']);
  });

  it('respects the limit and leaves excluded files out', () => {
    const list = [file('A.md', { mtime: 3 }), file('B.md', { mtime: 2, ignored: true }), file('C.md', { mtime: 1 })];
    expect(texts(rankEmpty(list, 1))).toEqual(['A']);
    expect(texts(rankEmpty(list, 10))).toEqual(['A', 'C']);
  });
});

describe('rank', () => {
  it('prefers a match in the file name over one in the folders', () => {
    const list = [file('Roadmap/Notes.md'), file('Projects/Roadmap.md')];
    expect(texts(rank('road', list, 10))[0]).toBe('Projects/Roadmap');
  });

  it('still finds a file by its folder, with ranges that point into the whole path', () => {
    const [found] = rank('proj road', [file('Projects/HakDoc/Roadmap.md')], 10);
    expect(found?.candidate.path).toBe('Projects/HakDoc/Roadmap.md');
    expect(found?.matches[0]).toEqual([0, 4]);
  });

  it('reports name matches as ranges of the full text', () => {
    const [found] = rank('road', [file('Projects/Roadmap.md')], 10);
    expect(found?.matches).toEqual([[9, 13]]);
  });

  it('ranks the shorter of two equally good names first', () => {
    expect(texts(rank('not', [file('Notes and more.md'), file('Notes.md')], 10))).toEqual(['Notes', 'Notes and more']);
  });

  it('finds Turkish names without their diacritics', () => {
    expect(texts(rank('gunluk', [file('Reference/Günlük Notlar.md'), file('Welcome.md')], 10))).toEqual(['Reference/Günlük Notlar']);
  });

  it('lets a recently opened file win a near tie but not a clearly better match', () => {
    const tie = [file('Plan B.md'), file('Plan A.md', { recency: 0 })];
    expect(texts(rank('plan', tie, 10))[0]).toBe('Plan A');
    const clear = [file('Planning for the next quarter.md', { recency: 0 }), file('Plan.md')];
    expect(texts(rank('plan', clear, 10))[0]).toBe('Plan');
  });

  it('offers aliases and unresolved links, what exists before what does not', () => {
    const list = [unresolved('Glossary'), file('Glossary.md'), alias('Reference/Terms.md', 'Glossary of terms')];
    const found = rank('gloss', list, 10);
    expect(found.map((entry) => entry.candidate.kind)).toEqual(['file', 'alias', 'unresolved']);
  });

  it('puts the note whose name was typed in full first', () => {
    const list = [file('Daily notes archive.md', { recency: 0 }), file('Old/Daily Notes.md')];
    expect(texts(rank('daily notes', list, 10))[0]).toBe('Old/Daily Notes');
  });

  it('puts excluded files last', () => {
    const list = [file('Archive/Plan.md', { ignored: true }), file('Planning notes for later.md')];
    expect(texts(rank('plan', list, 10))).toEqual(['Planning notes for later', 'Archive/Plan']);
  });

  it('cuts the list at the limit', () => {
    const list = Array.from({ length: 30 }, (_, index) => file(`Note ${index}.md`));
    expect(rank('note', list, 7)).toHaveLength(7);
  });

  it('answers a 5,000-file vault quickly', () => {
    const list = Array.from({ length: 5000 }, (_, index) => file(`Folder ${index % 40}/Sub ${index % 7}/Meeting notes ${index}.md`));
    rank('warm up', list, 50);
    const started = performance.now();
    const found = rank('meet 42', list, 50);
    const elapsed = performance.now() - started;
    expect(found.length).toBeGreaterThan(0);
    console.log(`[switcher] ranking 5,000 files for one keystroke: ${elapsed.toFixed(1)} ms`);
    // Generous on purpose: the machine running the suite is shared. The log line has the real figure.
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('headings', () => {
  const headings: HeadingCandidate[] = [
    { path: 'A.md', fileText: 'A', heading: 'Introduction', level: 1, line: 0, fileRank: 0 },
    { path: 'A.md', fileText: 'A', heading: 'Links', level: 2, line: 4, fileRank: 0 },
    { path: 'B.md', fileText: 'B', heading: 'Links', level: 2, line: 2, fileRank: 1 },
  ];

  it('splits a query at the first #', () => {
    expect(splitHeadingQuery('note')).toBeNull();
    expect(splitHeadingQuery('note#head')).toEqual({ file: 'note', heading: 'head' });
    expect(splitHeadingQuery('#a#b')).toEqual({ file: '', heading: 'a#b' });
  });

  it('lists every heading in document order for an empty heading query', () => {
    expect(rankHeadings('', headings, 10).map((entry) => entry.candidate.heading)).toEqual(['Introduction', 'Links', 'Links']);
  });

  it('filters by the heading text and prefers the better matching file', () => {
    const found = rankHeadings('link', headings, 10);
    expect(found.map((entry) => entry.candidate.path)).toEqual(['A.md', 'B.md']);
    expect(found[0]?.matches).toEqual([[0, 4]]);
  });
});

describe('pathToCreate', () => {
  it('puts a bare name into the folder for new notes', () => {
    expect(pathToCreate('  New idea ', '')).toBe('New idea.md');
    expect(pathToCreate('New idea', '/')).toBe('New idea.md');
    expect(pathToCreate('New idea', 'Inbox')).toBe('Inbox/New idea.md');
  });

  it('takes a name with folders from the vault root and does not double the extension', () => {
    expect(pathToCreate('Projects/New/Plan.md', 'Inbox')).toBe('Projects/New/Plan.md');
  });

  it('refuses names that cannot be files or would break links', () => {
    for (const bad of ['', '   ', 'a//b', '../up', 'what?', 'a:b', 'tag#x', 'bracket]', '.hidden', 'a/.b']) {
      expect(pathToCreate(bad, '')).toBeNull();
    }
  });

  it('refuses a name no file system would store (more than 255 bytes with the extension)', () => {
    expect(pathToCreate('x'.repeat(252), '')).toBe(`${'x'.repeat(252)}.md`);
    expect(pathToCreate('x'.repeat(253), '')).toBeNull();
    expect(pathToCreate('x'.repeat(300), 'Inbox')).toBeNull();
    // Bytes, not characters: Turkish letters and emoji take more than one.
    expect(pathToCreate('ş'.repeat(127), '')).toBeNull();
    expect(pathToCreate(`${'y'.repeat(256)}/note`, '')).toBeNull();
    expect(pathToCreate(`${'y'.repeat(255)}/note`, '')).toBe(`${'y'.repeat(255)}/note.md`);
  });
});

describe('existingFilePath', () => {
  const list = [file('Welcome.md'), file('Reference/Glossary.md'), file('Pics/İstanbul.png'), alias('Welcome.md', 'Start'), unresolved('welcome later')];

  it('finds the file a new note would collide with, whatever the letter case', () => {
    expect(existingFilePath('Welcome.md', list)).toBe('Welcome.md');
    expect(existingFilePath('welcome.md', list)).toBe('Welcome.md');
    expect(existingFilePath('REFERENCE/glossary.md', list)).toBe('Reference/Glossary.md');
  });

  it('ignores aliases, unresolved links and other files', () => {
    expect(existingFilePath('Start.md', list)).toBeNull();
    expect(existingFilePath('welcome later.md', list)).toBeNull();
    expect(existingFilePath('Glossary.md', list)).toBeNull();
  });
});
