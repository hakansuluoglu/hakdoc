import { afterEach, describe, expect, it } from 'vitest';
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
