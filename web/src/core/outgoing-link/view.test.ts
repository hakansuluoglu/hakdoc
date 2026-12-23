import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@shared/markdown/metadata.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/markdown/metadata.ts')>();
  return { ...actual, extractMetadata: vi.fn(actual.extractMetadata) };
});

import type * as O from 'obsidian';
import { parseFrontMatterAliases } from '@obsidian';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { lineContext } from '../backlink/kit/context';
import { excludedRanges, findMentions } from '../backlink/kit/mentions';
import { createPaneApp, fakeLeaf, flush, type PaneApp } from '../backlink/kit/testing';
import { OutgoingLinkView } from './view';

/* eslint-disable @typescript-eslint/no-explicit-any */

type Shown = Array<[path: string, count: number, hits: Array<[line: number, text: string]>]>;

/** What the unlinked section lists: per note, its count and each hit's line and highlighted text. */
async function shown(entries: Array<{ file: O.TFile; count: number; load(): Promise<any[]> }>): Promise<Shown> {
  const out: Shown = [];
  for (const entry of entries) {
    const matches = await entry.load();
    out.push([entry.file.path, entry.count, matches.map((match) => [match.line, match.text.slice(match.highlights[0][0], match.highlights[0][1])])]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

/** The unlinked mentions found by looking for every name of every other note in the whole text. */
function everyName(rig: PaneApp, file: O.TFile, text: string): Shown {
  const lower = text.toLocaleLowerCase();
  const owners = new Map<string, O.TFile>();
  const names: string[] = [];
  for (const other of rig.vault.getMarkdownFiles()) {
    if (other === file) continue;
    const aliases = parseFrontMatterAliases(rig.metadataCache.getFileCache(other)?.frontmatter ?? null) ?? [];
    for (const name of [other.basename, ...aliases]) {
      const key = name.trim().toLocaleLowerCase();
      if (key.length < 3 || owners.has(key) || !lower.includes(key)) continue;
      owners.set(key, other);
      names.push(name.trim());
    }
  }
  const found = new Map<string, Array<[number, string]>>();
  for (const mention of findMentions(text, names, excludedRanges(extractMetadata(text)))) {
    const path = owners.get(mention.name.toLocaleLowerCase())!.path;
    const context = lineContext(text, [[mention.from, mention.to]]);
    const hit: [number, string] = [context.line, context.text.slice(context.highlights[0]![0], context.highlights[0]![1])];
    if (found.has(path)) found.get(path)!.push(hit);
    else found.set(path, [hit]);
  }
  return Array.from(found, ([path, hits]): Shown[number] => [path, hits.length, hits]).sort((a, b) => a[0].localeCompare(b[0]));
}

/** Opens the pane on `path` with its unlinked section unfolded; `entries` holds the latest list. */
async function openPane(rig: PaneApp, path: string, text: string): Promise<{ pane: OutgoingLinkView; file: O.TFile; latest(): Promise<Shown> }> {
  const file = rig.vault.files.get(path)!;
  rig.workspace.open(file, text);
  const pane = new OutgoingLinkView(fakeLeaf(rig.app));
  let entries: any[] = [];
  const tree = (pane as any).unlinked;
  const setEntries = tree.setEntries.bind(tree);
  tree.setEntries = (next: any[]) => {
    entries = next;
    setEntries(next);
  };
  await pane.open(document.body);
  await pane.setState({ unlinkedCollapsed: false }, { history: false });
  await flush();
  return { pane, file, latest: () => shown(entries) };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('unlinked mentions in the outgoing links pane', () => {
  it('links a moved mention in the text and leaves the property and the code alone', async () => {
    const note = '---\nrelated: Foo # see\ntitle: \'Foo\'\n---\nWe talk about Foo here.\n\n```\nFoo()\n```\n';
    const rig = createPaneApp({ 'Foo.md': '# Foo\n', 'Note.md': note });
    const file = rig.vault.files.get('Note.md')!;
    const foo = rig.vault.files.get('Foo.md')!;
    const view = rig.workspace.open(file, note);
    const pane = new OutgoingLinkView(fakeLeaf(rig.app));
    await pane.open(document.body);
    await flush();

    // The mention as the pane found it, then a line typed above it.
    const from = note.indexOf('Foo here');
    const mention = { from, to: from + 3, text: 'Foo', name: 'Foo' };
    const typed = note.replace('We talk', 'A new first line of the body.\nWe talk');
    view.text = typed;
    await (pane as any).linkMention(file, foo, mention);
    expect(view.text).toBe(typed.replace('about Foo here', 'about [[Foo]] here'));
    expect(rig.vault.texts.get('Note.md')).toBe(note);
    await pane.close();
  });
});

describe('unlinked mentions while typing', () => {
  const note = [
    '---',
    'aliases: [Plan B]',
    'related: Code Name',
    '---',
    'The Project Plan is due. See the plan and Plan B, also C++ Primer and (draft) ideas.',
    'İstanbul and istanbul, IŞIK and ışık, foo_bar and foo_barbaz, common and Common, ab.',
    '`Code Name` and',
    '```',
    'Code Name',
    '```',
    'Last line names Project plan again.',
    '',
  ].join('\n');
  const notes = (): Record<string, string> => ({
    'Note.md': note,
    'Plan B.md': '',
    'Project Plan.md': '',
    'Plan.md': '',
    'C++ Primer.md': '',
    '(draft) ideas.md': '',
    'İstanbul.md': '',
    'Işık.md': '---\naliases: [ışık]\n---\n',
    'ab.md': '',
    'foo_bar.md': '',
    'Shared.md': '---\naliases: [Common]\n---\n',
    'Other.md': '---\naliases: [common]\n---\n',
    'Code Name.md': '',
    'Delta.md': '',
  });

  it('lists what looking for every name of every note in the whole text finds', async () => {
    const rig = createPaneApp(notes());
    const { pane, file, latest } = await openPane(rig, 'Note.md', note);
    const want = everyName(rig, file, note);
    expect(want.map(([path]) => path)).toContain('Plan B.md');
    expect(want.map(([path]) => path)).toContain('(draft) ideas.md');
    expect(await latest()).toEqual(want);
    await pane.close();
  });

  it('neither goes through every note nor parses the text twice on a pause in typing, and stays right', async () => {
    const rig = createPaneApp(notes());
    for (let at = 0; at < 50; at++) rig.vault.add(`Filler ${at}.md`, `---\naliases: [Filler alias ${at}]\n---\n`);
    const { pane, file, latest } = await openPane(rig, 'Note.md', note);
    const reads = vi.spyOn(rig.metadataCache, 'getFileCache');
    vi.mocked(extractMetadata).mockClear();

    let text = note;
    for (const typed of [' Delta', ' and Filler alias 7', ' and filler 3']) {
      text = text.replace('Last', `Last${typed}`);
      rig.workspace.trigger('quick-preview', file, text);
      await flush(300);
      pane.onResize();
      await flush();
    }
    expect(reads).not.toHaveBeenCalled();
    expect(extractMetadata).toHaveBeenCalledTimes(3);
    const now = await latest();
    expect(now).toEqual(everyName(rig, file, text));
    expect(now.map(([path]) => path)).toEqual(expect.arrayContaining(['Delta.md', 'Filler 7.md', 'Filler 3.md']));
    await pane.close();
  });

  it('learns the aliases of notes the index had not read yet when the list was first made', async () => {
    const rig = createPaneApp({ ...notes(), 'Delta.md': '---\naliases: [Fourth]\n---\n' });
    const text = `${note}Fourth is here.\n`;
    // At start-up the index has not read every note yet; notes it then takes from its own store
    // send no `changed`, only the end of the first pass is announced.
    const read = rig.metadataCache.getFileCache.bind(rig.metadataCache);
    let booting = true;
    rig.metadataCache.getFileCache = (file: O.TFile) => (booting && file.path === 'Delta.md' ? null : read(file));
    const { pane, file, latest } = await openPane(rig, 'Note.md', text);
    expect((await latest()).map(([path]) => path)).not.toContain('Delta.md');

    booting = false;
    rig.metadataCache.trigger('finished');
    (pane as any).setText(file, text);
    await flush();
    expect((await latest()).map(([path]) => path)).toContain('Delta.md');
    await pane.close();
  });

  it('learns about notes that were created, deleted or given another alias', async () => {
    const rig = createPaneApp(notes());
    const text = `${note}Epsilon, Fourth and Delta.\n`;
    const { pane, file, latest } = await openPane(rig, 'Note.md', text);
    const retype = async (): Promise<Shown> => {
      (pane as any).setText(file, text);
      await flush();
      return latest();
    };
    expect((await retype()).map(([path]) => path)).not.toContain('Epsilon.md');

    rig.vault.add('Epsilon.md', '');
    expect((await retype()).map(([path]) => path)).toContain('Epsilon.md');

    // A save of a note whose aliases stay the same does not send the pane through every note again.
    const reads = vi.spyOn(rig.metadataCache, 'getFileCache');
    rig.vault.externalWrite(rig.vault.files.get('Plan.md')!, 'Some text.\n');
    await retype();
    expect(reads.mock.calls.every(([read]) => read.path === 'Plan.md')).toBe(true);

    const delta = rig.vault.files.get('Delta.md')!;
    rig.vault.externalWrite(delta, '---\naliases: [Fourth]\n---\n');
    expect((await retype()).find(([path]) => path === 'Delta.md')?.[1]).toBe(2);

    rig.vault.files.delete('Delta.md');
    rig.vault.texts.delete('Delta.md');
    rig.vault.trigger('delete', delta);
    expect((await retype()).map(([path]) => path)).not.toContain('Delta.md');
    expect(await latest()).toEqual(everyName(rig, file, text));
    await pane.close();
  });
});
