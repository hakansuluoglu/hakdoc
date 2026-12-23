import { afterEach, describe, expect, it } from 'vitest';
import { createPaneApp, fakeLeaf, flush } from '../backlink/kit/testing';
import { OutgoingLinkView } from './view';

/* eslint-disable @typescript-eslint/no-explicit-any */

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
