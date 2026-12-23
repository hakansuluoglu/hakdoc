// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@obsidian/ui/notice', () => import('@obsidian/plugin/testing/fake-ui'));

import { MetadataTypeManager } from '@obsidian/metadata/metadata-type-manager';
import { Notice } from '@obsidian/plugin/testing/fake-ui';
import { createPaneApp, fakeLeaf } from '../backlink/kit/testing';
import { AllPropertiesView } from './all-view';

/* eslint-disable @typescript-eslint/no-explicit-any */

afterEach(() => {
  Notice.reset();
  document.body.replaceChildren();
});

function typesStub(assigned: Record<string, string> = {}): any {
  return {
    registeredTypeWidgets: {},
    getAssignedWidget: (name: string) => assigned[name.toLowerCase()] ?? null,
    setType: vi.fn(),
    unsetType: vi.fn(),
    on: () => ({}),
  };
}

describe('renaming a property in the all properties pane', () => {
  it('renames it in open and closed notes byte for byte, and counts a note whose frontmatter cannot be read', async () => {
    const closed = '---\nstatus: draft # keep this\nzip: 01234\nversion: 1.10\ntags: [a, b]\nhex: 0x1F\n---\nBody with status: draft\n';
    const open = "---\n# status: in a comment\ntitle: 'It''s'\nStatus:  open\nnotes: |\n  status: inside\n---\nText\n";
    const broken = '---\nstatus: a\ntitle: A\ntitle: B\n---\nText\n';
    const brokenWithout = '---\ntitle: A\ntitle: B\n---\nText\n';
    const other = '---\ntitle: no status\n---\n';
    const rig = createPaneApp({ 'Closed.md': closed, 'Broken.md': broken, 'Broken without.md': brokenWithout, 'Other.md': other, 'Open.md': open });
    rig.app.metadataTypeManager = typesStub();
    const view = rig.workspace.open(rig.vault.files.get('Open.md')!, open);
    const pane = new AllPropertiesView(fakeLeaf(rig.app));

    await (pane as any).rename({ name: 'status', widget: 'text', occurrences: 2 }, 'state');

    expect(rig.vault.texts.get('Closed.md')).toBe('---\nstate: draft # keep this\nzip: 01234\nversion: 1.10\ntags: [a, b]\nhex: 0x1F\n---\nBody with status: draft\n');
    expect(view.text).toBe("---\n# status: in a comment\ntitle: 'It''s'\nstate:  open\nnotes: |\n  status: inside\n---\nText\n");
    expect(rig.vault.texts.get('Broken.md')).toBe(broken);
    expect(rig.vault.texts.get('Broken without.md')).toBe(brokenWithout);
    expect(rig.vault.texts.get('Other.md')).toBe(other);
    // Only the closed note is written to disk; the open one is edited in its editor.
    expect(rig.vault.writes).toEqual(['Closed.md']);
    expect(Notice.messages).toEqual(['Renamed the property in 2 notes. 1 note could not be changed.']);
  });
});

describe('the type of a renamed property', () => {
  async function renameWithTypes(notes: Record<string, string>, from: string, to: string): Promise<{ rig: ReturnType<typeof createPaneApp>; types: MetadataTypeManager; written: () => Record<string, string> }> {
    const rig = createPaneApp(notes);
    const writes: Array<{ types: Record<string, string> }> = [];
    (rig.vault as any).writeConfigJson = async (_name: string, data: { types: Record<string, string> }) => {
      writes.push(data);
    };
    const types = new MetadataTypeManager(rig.app);
    rig.app.metadataTypeManager = types;
    types.setType(from, 'date');
    await types.save();
    await (new AllPropertiesView(fakeLeaf(rig.app)) as any).rename({ name: from, widget: 'date', occurrences: Object.keys(notes).length }, to);
    await types.save();
    return { rig, types, written: () => writes[writes.length - 1]!.types };
  }

  it('stays with the property when only the case of its name changes', async () => {
    const { rig, types, written } = await renameWithTypes({ 'A.md': '---\ndue: 2024-01-05 # d\n---\n', 'B.md': "---\ndue: '2024-02-01'\n---\n" }, 'due', 'Due');
    expect(rig.vault.texts.get('A.md')).toBe('---\nDue: 2024-01-05 # d\n---\n');
    expect(rig.vault.texts.get('B.md')).toBe("---\nDue: '2024-02-01'\n---\n");
    expect(types.getAssignedWidget('Due')).toBe('date');
    expect(written().Due).toBe('date');
    expect(written()).not.toHaveProperty('due');
  });

  it('moves to the new name', async () => {
    const { types, written } = await renameWithTypes({ 'A.md': '---\ndue: 2024-01-05\n---\n' }, 'due', 'deadline');
    expect(types.getAssignedWidget('deadline')).toBe('date');
    expect(types.getAssignedWidget('due')).toBeNull();
    expect(written().deadline).toBe('date');
    expect(written()).not.toHaveProperty('due');
  });
});
