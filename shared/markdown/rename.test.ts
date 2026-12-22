/** Link rewriting after a rename: design/compat/vault-format.md section 2.8. */
import { describe, expect, it } from 'vitest';
import { extractMetadata } from './metadata.ts';
import { planLinkRewrites, rewriteLinksForRename } from './rename.ts';
import type { RenameContext } from './rename.ts';
import { LinkResolver } from './resolver.ts';

const VAULT = ['Home.md', 'A/Target.md', 'B/Target.md', 'A/Source.md', 'B/Source.md', 'Notes/Alpha.md', 'Notes/Beta.md', 'assets/pic.png'];

/** Applies renames to a copy of the vault and rewrites one note's text. */
function rewrite(
  text: string,
  sourcePath: string,
  renames: Record<string, string>,
  extra: Partial<RenameContext> = {},
): string {
  const before = new LinkResolver(VAULT);
  const after = before.clone();
  for (const [from, to] of Object.entries(renames)) after.rename(from, to);
  const renamed = new Map(Object.entries(renames));
  return rewriteLinksForRename(text, extractMetadata(text), {
    sourcePath: renamed.get(sourcePath) ?? sourcePath,
    oldSourcePath: sourcePath,
    before,
    after,
    renamed,
    ...extra,
  });
}

describe('rename A/Target.md -> A/Renamed.md while B/Target.md exists', () => {
  const renames = { 'A/Target.md': 'A/Renamed.md' };

  it('rewrites a link by path to the shortest form', () => {
    expect(rewrite('See [[A/Target]].', 'Home.md', renames)).toBe('See [[Renamed]].');
  });

  it('rewrites a bare link that resolved to the renamed file', () => {
    expect(rewrite('See [[Target]].', 'A/Source.md', renames)).toBe('See [[Renamed]].');
  });

  it('leaves a bare link alone when its candidate list is unchanged', () => {
    // From B/, `Target` resolved to B/Target.md first and A/Target.md second: the list changed, the target did not.
    expect(rewrite('See [[Target]].', 'B/Source.md', renames)).toBe('See [[Target]].');
    expect(rewrite('See [[B/Target]].', 'Home.md', renames)).toBe('See [[B/Target]].');
  });

  it('converts a link whose candidate list shrank to the current format', () => {
    expect(rewrite('See [[Target.md]].', 'B/Source.md', renames)).toBe('See [[Target]].');
  });

  it('keeps subpath, alias and the embed mark', () => {
    expect(rewrite('![[A/Target#Heading|shown]] [[A/Target#^blk]]', 'Home.md', renames)).toBe(
      '![[Renamed#Heading|shown]] [[Renamed#^blk]]',
    );
  });

  it('updates an alias that repeated the old file name of a path link', () => {
    expect(rewrite('[[A/Target|Target]] [[A/Target|other]]', 'Home.md', renames)).toBe('[[Renamed|Renamed]] [[Renamed|other]]');
  });
});

describe('move Notes/Alpha.md -> Archive/Alpha.md', () => {
  const renames = { 'Notes/Alpha.md': 'Archive/Alpha.md' };

  it('leaves links that still resolve to it untouched', () => {
    const text = '[[Alpha]], [[Alpha#^blk1]], ![[Alpha#Heading Two]]';
    expect(rewrite(text, 'Home.md', renames)).toBe(text);
  });

  it('rewrites a Markdown link that named the old folder', () => {
    expect(rewrite('[md alpha](Notes/Alpha.md)', 'Home.md', renames)).toBe('[md alpha](Alpha.md)');
  });

  it('keeps angle brackets and the title of a Markdown link', () => {
    expect(rewrite('[x](<Notes/Alpha.md> "Title")', 'Home.md', renames)).toBe('[x](<Alpha.md> "Title")');
    expect(rewrite('[x](Notes/Alpha.md#Heading%20Two "T")', 'Home.md', renames)).toBe('[x](Alpha.md#Heading%20Two "T")');
  });
});

describe('rename a note', () => {
  const renames = { 'Notes/Alpha.md': 'Notes/Space Name.md' };

  it('rewrites wikilinks and encodes Markdown link destinations', () => {
    expect(rewrite('[[Alpha]] and [a](Notes/Alpha.md)', 'Home.md', renames)).toBe('[[Space Name]] and [a](Space%20Name.md)');
  });

  it('updates Markdown link text only when it was exactly the old name or the old path', () => {
    expect(rewrite('[Alpha](Notes/Alpha.md) [Notes/Alpha](Notes/Alpha.md) [alpha!](Notes/Alpha.md)', 'Home.md', renames)).toBe(
      '[Space Name](Space%20Name.md) [Notes/Space Name](Space%20Name.md) [alpha!](Space%20Name.md)',
    );
  });

  it('rewrites frontmatter links in place', () => {
    const text = '---\nrelated: "[[Alpha]]"\nlist:\n  - "[[Alpha|shown]]"\n  - "[[Beta]]"\nnote: see [[Alpha]] later\n---\nBody [[Alpha]].\n';
    expect(rewrite(text, 'Home.md', renames)).toBe(
      '---\nrelated: "[[Space Name]]"\nlist:\n  - "[[Space Name|shown]]"\n  - "[[Beta]]"\nnote: see [[Alpha]] later\n---\nBody [[Space Name]].\n',
    );
  });
});

describe('rename an attachment', () => {
  it('keeps the size and an escaped pipe', () => {
    const renames = { 'assets/pic.png': 'assets/photo.png' };
    expect(rewrite('![[pic.png|100x50]]', 'Home.md', renames)).toBe('![[photo.png|100x50]]');
    expect(rewrite('| a |\n|---|\n| ![[pic.png\\|20]] |\n', 'Home.md', renames)).toBe('| a |\n|---|\n| ![[photo.png\\|20]] |\n');
    expect(rewrite('![alt|64](assets/pic.png)', 'Home.md', renames)).toBe('![alt|64](photo.png)');
  });
});

describe('moving the note that contains the links', () => {
  it('rewrites relative links that no longer resolve from the new folder', () => {
    const renames = { 'Notes/Beta.md': 'Archive/Old/Beta.md' };
    expect(rewrite('[[./Alpha]] and [[Alpha]] and [[#Local]]', 'Notes/Beta.md', renames)).toBe('[[Alpha]] and [[Alpha]] and [[#Local]]');
  });
});

describe('what is left alone', () => {
  it('returns the same text when nothing is affected', () => {
    const text = '[[Alpha]] [[Nope]] [ext](https://example.com) `[[A/Target]]`';
    expect(rewrite(text, 'Home.md', { 'Notes/Beta.md': 'Notes/Gamma.md' })).toBe(text);
  });

  it('does not touch links that were already unresolved', () => {
    expect(rewrite('[[Renamed]]', 'Home.md', { 'A/Target.md': 'A/Renamed.md' })).toBe('[[Renamed]]');
  });

  it('ignores a cache that does not belong to the text', () => {
    const before = new LinkResolver(VAULT);
    const after = before.clone();
    after.rename('Notes/Alpha.md', 'Notes/Omega.md');
    const stale = extractMetadata('[[Alpha]] here');
    const context = { sourcePath: 'Home.md', before, after, renamed: new Map([['Notes/Alpha.md', 'Notes/Omega.md']]) };
    expect(rewriteLinksForRename('changed [[Alpha]] here', stale, context)).toBe('changed [[Alpha]] here');
  });

  it('uses the configured link format for what it rewrites', () => {
    const renames = { 'Notes/Alpha.md': 'Notes/Omega.md' };
    expect(rewrite('[[Alpha]]', 'A/Source.md', renames, { newLinkFormat: 'relative' })).toBe('[[../Notes/Omega]]');
    expect(rewrite('[[Alpha]]', 'A/Source.md', renames, { newLinkFormat: 'absolute' })).toBe('[[Notes/Omega]]');
  });
});

describe('planLinkRewrites', () => {
  it('returns ordered, non-overlapping edits', () => {
    const text = '[[Alpha]] middle [[Alpha|x]]';
    const before = new LinkResolver(VAULT);
    const after = before.clone();
    after.rename('Notes/Alpha.md', 'Notes/Omega.md');
    const edits = planLinkRewrites(text, extractMetadata(text), {
      sourcePath: 'Home.md',
      before,
      after,
      renamed: new Map([['Notes/Alpha.md', 'Notes/Omega.md']]),
    });
    expect(edits).toStrictEqual([
      { start: 0, end: 9, text: '[[Omega]]' },
      { start: 17, end: 28, text: '[[Omega|x]]' },
    ]);
  });
});
