import { afterEach, describe, expect, it } from 'vitest';
import { createPaneApp, fakeLeaf, flush } from '../backlink/kit/testing';
import { FilePropertiesView } from './file-view';

/* eslint-disable @typescript-eslint/no-explicit-any */

afterEach(() => {
  document.body.replaceChildren();
});

/** Shown by the pane itself (the test DOM has no layout, so `isShown()` cannot tell). */
function visible(el: HTMLElement): boolean {
  return el.style.display !== 'none';
}

describe('the file properties pane', () => {
  it('stops editing a note whose tab changes to a view that is not Markdown, and never writes a second frontmatter block', async () => {
    const board = "---\nkanban-plugin: basic # board\ntitle: 'It''s \"done\"'\nzip: 01234\nnotes: |\n  first\n  second\n---\n\n## Todo\n\n- [ ] card\n";
    const rig = createPaneApp({ 'Board.md': board });
    const file = rig.vault.files.get('Board.md')!;
    const markdown = rig.workspace.open(file, board);
    const pane = new FilePropertiesView(fakeLeaf(rig.app));
    await pane.open(document.body);
    const editor = (pane as any).editor;
    const empty = pane.contentEl.querySelector<HTMLElement>('.pane-empty')!;
    expect(visible(editor.containerEl)).toBe(true);
    expect(Object.keys(editor.properties)).toEqual(['kanban-plugin', 'title', 'zip', 'notes']);

    // The tab now shows the same note in a plugin's own view: `file-open` does not fire, only `layout-change`.
    rig.workspace.leaves[0]!.view = { file, getViewType: () => 'kanban' };
    rig.workspace.trigger('layout-change');
    expect(visible(editor.containerEl)).toBe(false);
    expect(visible(empty)).toBe(true);

    // The plugin saves the note; the index refills the hidden block with what is on disk.
    rig.vault.externalWrite(file, board);
    await flush(200);
    expect(Object.keys(editor.properties)).toEqual(['kanban-plugin', 'title', 'zip', 'notes']);
    editor.addProperty();
    await flush();
    expect(rig.vault.texts.get('Board.md')).toBe(board);
    expect(rig.vault.writes).toEqual([]);

    // Back to Markdown: the block shows the note again and edits go through its editor.
    rig.workspace.leaves[0]!.view = markdown;
    rig.workspace.trigger('layout-change');
    expect(visible(editor.containerEl)).toBe(true);
    expect(visible(empty)).toBe(false);
    expect(Object.keys(editor.properties)).toEqual(['kanban-plugin', 'title', 'zip', 'notes']);
    editor.addProperty();
    expect(markdown.text).toContain('property:');
    expect(markdown.text.match(/^---$/gm)).toHaveLength(2);
    expect(rig.vault.writes).toEqual([]);
    await pane.close();
  });
});
