import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPaneApp, flush } from './kit/testing';
import { BacklinkList } from './list';

/* eslint-disable @typescript-eslint/no-explicit-any */

afterEach(() => {
  document.body.replaceChildren();
});

// A note that names Foo in a property, in its text and in a code block.
const NOTE = '---\nrelated: Foo # see\ntitle: \'Foo\'\n---\nWe talk about Foo here.\n\n```\nFoo()\n```\n';
// The same note with a line typed above the mention: the stored offsets are out of date.
const TYPED = NOTE.replace('We talk', 'A new first line of the body.\nWe talk');

function setUp(): { rig: ReturnType<typeof createPaneApp>; list: BacklinkList; foo: any; note: any } {
  const rig = createPaneApp({ 'Foo.md': '# Foo\n', 'Note.md': NOTE });
  const list = new BacklinkList(rig.app, document.body, { hoverPopover: null }, 'backlink');
  list.load();
  list.setState({ unlinkedCollapsed: false });
  return { rig, list, foo: rig.vault.files.get('Foo.md'), note: rig.vault.files.get('Note.md') };
}

describe('unlinked mentions in the backlinks pane', () => {
  it('finds a moved mention again only outside the frontmatter and code of the note', async () => {
    const { rig, list, foo, note } = setUp();
    list.setFile(foo);
    await flush();
    const stored = (list as any).mentions.get('Note.md');
    expect(stored.map((mention: any) => mention.from)).toEqual([NOTE.indexOf('Foo here')]);

    rig.workspace.open(note, TYPED);
    const matches = await (list as any).loadUnlinkedMatches(foo, note, stored, false);
    expect(matches).toHaveLength(1);
    expect(matches[0].text).toContain('We talk about Foo here.');
  });

  it('links the moved mention in the text and leaves the property and the code alone', async () => {
    const { rig, list, foo, note } = setUp();
    list.setFile(foo);
    await flush();
    const stored = (list as any).mentions.get('Note.md');

    // The row was loaded before the typing; its mention still has the old position.
    const view = rig.workspace.open(note, TYPED);
    await (list as any).linkMention(foo, note, stored[0]);
    expect(view.text).toBe(TYPED.replace('about Foo here', 'about [[Foo]] here'));
    expect(rig.vault.texts.get('Note.md')).toBe(NOTE);
  });

  it('links nothing when the only occurrences left are in the frontmatter or code', async () => {
    const { rig, list, foo, note } = setUp();
    list.setFile(foo);
    await flush();
    const stored = (list as any).mentions.get('Note.md');

    const without = TYPED.replace('We talk about Foo here.', 'We talk about it here.');
    const view = rig.workspace.open(note, without);
    await (list as any).linkMention(foo, note, stored[0]);
    expect(view.text).toBe(without);
  });
});

/** The server's in-memory index: which notes contain which of the terms (bit i for terms[i]). */
function lookup(rig: ReturnType<typeof createPaneApp>, terms: string[]): { files: Array<[string, number]>; indexed: number } {
  const files: Array<[string, number]> = [];
  for (const [path, text] of rig.vault.texts) {
    let mask = 0;
    terms.forEach((term, at) => {
      if (text.toLowerCase().includes(term.toLowerCase())) mask |= 1 << at;
    });
    if (mask !== 0) files.push([path, mask]);
  }
  return { files, indexed: rig.vault.texts.size };
}

describe('looking for unlinked mentions', () => {
  const aliases = Array.from({ length: 34 }, (_, at) => `Alias number ${at}`);
  const notes = {
    'Project Plan.md': `---\naliases:\n${aliases.map((alias) => `  - ${alias}`).join('\n')}\n---\n`,
    'Mentions.md': 'The project plan and alias number 33 are here.\n',
    'Words.md': 'A plan for the project.\n',
    'Board.canvas': '{"nodes":[{"text":"Project Plan"}]}',
    'Other.md': 'Nothing.\n',
  };

  it('asks the in-memory index for whole names, at most 30 at a time, and reads only the notes it names', async () => {
    const rig = createPaneApp(notes);
    const search = vi.fn(async () => ({ results: [], truncated: false }));
    const searchTerms = vi.fn(async (terms: string[]) => lookup(rig, terms));
    rig.app.api = { search, searchTerms };
    const read = vi.spyOn(rig.vault, 'cachedRead');
    const list = new BacklinkList(rig.app, document.body, { hoverPopover: null }, 'backlink');
    list.load();
    list.setState({ unlinkedCollapsed: false });
    list.setFile(rig.vault.files.get('Project Plan.md')!);
    await flush();

    expect(search).not.toHaveBeenCalled();
    expect(searchTerms.mock.calls.map(([terms]) => terms.length)).toEqual([30, 5]);
    expect(searchTerms.mock.calls.flatMap(([terms]) => terms).sort()).toEqual(['Project Plan', ...aliases].sort());
    expect(read.mock.calls.map(([file]) => file.path)).toEqual(['Mentions.md']);
    const found = (list as any).mentions as Map<string, Array<{ text: string }>>;
    expect([...found.keys()]).toEqual(['Mentions.md']);
    expect(found.get('Mentions.md')!.map((mention) => mention.text)).toEqual(['project plan', 'alias number 33']);
  });

  it('stops asking about a note as soon as another one is shown', async () => {
    const rig = createPaneApp({ ...notes, 'Mentions.md': 'The project plan and other notes.\n' });
    const pending: Array<{ terms: string[]; answer(): void }> = [];
    const searchTerms = vi.fn(
      (terms: string[]) =>
        new Promise((resolve) => {
          pending.push({ terms, answer: () => resolve(lookup(rig, terms)) });
        }),
    );
    rig.app.api = { searchTerms };
    const read = vi.spyOn(rig.vault, 'cachedRead');
    const list = new BacklinkList(rig.app, document.body, { hoverPopover: null }, 'backlink');
    list.load();
    list.setState({ unlinkedCollapsed: false });
    list.setFile(rig.vault.files.get('Project Plan.md')!);
    await flush();
    list.setFile(rig.vault.files.get('Other.md')!);
    await flush();
    expect(pending.map((call) => call.terms.length)).toEqual([30, 1]);

    // The first note's answer arrives late: its second group is never asked and no note is read for it.
    pending[0]!.answer();
    await flush();
    expect(searchTerms).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();

    pending[1]!.answer();
    await flush();
    expect(read.mock.calls.map(([file]) => file.path)).toEqual(['Mentions.md']);
    expect([...((list as any).mentions as Map<string, unknown>).keys()]).toEqual(['Mentions.md']);
  });
});
