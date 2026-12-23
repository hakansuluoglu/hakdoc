import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@obsidian/ui/notice', () => import('@obsidian/plugin/testing/fake-ui'));

import { Menu, Platform, TFile } from '@obsidian';
import { Notice } from '@obsidian/plugin/testing/fake-ui';
import { FileManager } from '@obsidian/vault/file-manager';
import type { LinkUpdateChoice } from '@obsidian/vault/file-manager';
import type * as O from 'obsidian';
import { MENU_SOURCE } from './menu';
import { createRig, type Rig } from './testing';

/* eslint-disable @typescript-eslint/no-explicit-any */
const VAULT = ['Welcome.md', 'Projects/Alpha.md', 'Projects/Beta.md', 'Projects/Deep/Gamma.md', 'Attachments/pic.png', 'Attachments/data.xyz', 'Zed.md'];

let rig: Rig;

afterEach(() => {
  document.body.replaceChildren();
  (Notice as any).messages?.splice?.(0);
});

function click(el: Element, init: MouseEventInit = {}): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
}

function key(view: Rig['view'], name: string, init: KeyboardEventInit = {}): void {
  view.filesEl.focus();
  const evt = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(evt, 'target', { value: view.filesEl });
  (view.scope as any).handleKey(evt, { key: name, vkey: name, modifiers: init.shiftKey ? 'Shift' : init.metaKey ? 'Meta' : init.ctrlKey ? 'Ctrl' : '' });
}

function menuTitles(): string[] {
  return Array.from(document.querySelectorAll('.menu .menu-item-title'), (el) => el.textContent ?? '');
}

describe('file explorer view (dom-and-css §4.1)', () => {
  it('builds the pane without a view header and the tree with the contract classes', async () => {
    rig = await createRig(VAULT);
    const el = rig.view.containerEl;
    expect(el.getAttribute('data-type')).toBe('file-explorer');
    expect(el.querySelector('.view-header')).toBeNull();
    expect(Array.from(el.children, (child) => child.className)).toEqual(['nav-header', 'nav-files-container node-insert-event']);
    const buttons = Array.from(el.querySelectorAll('.nav-buttons-container > .clickable-icon.nav-action-button'));
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['New note', 'New folder', 'Change sort order', 'Auto-reveal current file', 'Expand all']);

    // Folders first, folded; the unsupported file is hidden.
    expect(rig.rows()).toEqual(['Attachments', 'Projects', 'Welcome.md', 'Zed.md']);
    const wrapper = rig.view.filesEl.firstElementChild as HTMLElement;
    expect(wrapper.firstElementChild?.className).toBe('');
    const folder = rig.row('Projects');
    expect(folder.className).toBe('tree-item-self nav-folder-title mod-collapsible is-clickable');
    expect(folder.parentElement?.className).toBe('tree-item nav-folder is-collapsed');
    expect(folder.getAttribute('draggable')).toBe('true');
    expect(folder.firstElementChild?.className).toBe('tree-item-icon collapse-icon is-collapsed');
    expect(folder.querySelector('svg.svg-icon.right-triangle')).not.toBeNull();
    expect(folder.children[1]?.className).toBe('tree-item-inner nav-folder-title-content');
    expect(folder.nextElementSibling?.className).toBe('tree-item-children nav-folder-children');
    const file = rig.row('Welcome.md');
    expect(file.className).toBe('tree-item-self nav-file-title tappable is-clickable');
    expect(file.parentElement?.className).toBe('tree-item nav-file');
    expect(file.firstElementChild?.className).toBe('tree-item-inner nav-file-title-content');
    expect(file.firstElementChild?.textContent).toBe('Welcome');
    expect(file.querySelector('.nav-file-tag')).toBeNull();
  });

  it('unfolds a folder on click, nests its rows, tags other file types, and remembers the fold per vault', async () => {
    rig = await createRig(VAULT);
    click(rig.row('Attachments'));
    expect(rig.rows()).toEqual(['Attachments', 'Attachments/pic.png', 'Projects', 'Welcome.md', 'Zed.md']);
    const row = rig.row('Attachments/pic.png');
    expect(row.querySelector('.nav-file-tag')?.textContent).toBe('png');
    expect(row.closest('.nav-folder-children')?.previousElementSibling).toBe(rig.row('Attachments'));
    expect(rig.row('Attachments').parentElement?.classList.contains('is-collapsed')).toBe(false);
    expect(rig.row('Attachments').getAttribute('aria-expanded')).toBe('true');
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(rig.app.storage['file-explorer-unfold']).toEqual(['Attachments']);

    const second = await createRig(VAULT, { storage: { 'file-explorer-unfold': ['Projects', 'Projects/Deep', 'Gone'] } });
    expect(second.rows()).toEqual(['Attachments', 'Projects', 'Projects/Deep', 'Projects/Deep/Gamma.md', 'Projects/Alpha.md', 'Projects/Beta.md', 'Welcome.md', 'Zed.md']);
    rig = second;
  });

  it('shows every file type when the setting asks for it', async () => {
    rig = await createRig(VAULT, { config: { showUnsupportedFiles: true }, storage: { 'file-explorer-unfold': ['Attachments'] } });
    expect(rig.rows()).toContain('Attachments/data.xyz');
    expect(rig.row('Attachments/data.xyz').querySelector('.nav-file-tag')?.textContent).toBe('xyz');
  });

  it('opens a file on click, in a new tab with Mod or the middle button, to the side with Mod+Alt', async () => {
    rig = await createRig(VAULT);
    const mod = Platform.isMacOS ? { metaKey: true } : { ctrlKey: true };
    click(rig.row('Welcome.md'));
    click(rig.row('Zed.md'), mod);
    click(rig.row('Zed.md'), { ...mod, altKey: true });
    rig.row('Welcome.md').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    expect(rig.opened).toEqual([
      ['Welcome.md', false],
      ['Zed.md', 'tab'],
      ['Zed.md', 'split'],
      ['Welcome.md', 'tab'],
    ]);
  });

  it('marks the file of the active tab and follows it', async () => {
    rig = await createRig(VAULT);
    rig.setActive('Zed.md');
    expect(rig.row('Zed.md').classList.contains('is-active')).toBe(true);
    rig.setActive('Welcome.md');
    expect(rig.row('Zed.md').classList.contains('is-active')).toBe(false);
    expect(rig.row('Welcome.md').classList.contains('is-active')).toBe(true);
  });

  it('reveals a file: unfolds the folders above it; auto-reveal does so for every opened file', async () => {
    rig = await createRig(VAULT);
    rig.view.reveal(rig.vault.getAbstractFileByPath('Projects/Deep/Gamma.md')!);
    expect(rig.rows()).toContain('Projects/Deep/Gamma.md');
    expect(rig.row('Projects/Deep/Gamma.md').classList.contains('is-selected')).toBe(true);

    const other = await createRig(VAULT);
    click(other.view.containerEl.querySelector('[aria-label="Auto-reveal current file"]')!);
    expect(other.view.getState()).toMatchObject({ autoReveal: true });
    other.setActive('Projects/Alpha.md');
    expect(other.rows()).toContain('Projects/Alpha.md');
    expect(other.row('Projects/Alpha.md').classList.contains('is-active')).toBe(true);
    rig = other;
  });

  it('keeps the sort order in the view state and in the config, and applies it', async () => {
    rig = await createRig(VAULT);
    expect(rig.view.getState()).toMatchObject({ sortOrder: 'alphabetical', autoReveal: false });
    rig.view.setSortOrder('alphabeticalReverse');
    expect(rig.rows()).toEqual(['Projects', 'Attachments', 'Zed.md', 'Welcome.md']);
    expect(rig.vault.config.fileSortOrder).toBe('alphabeticalReverse');
    expect(rig.view.getState()).toMatchObject({ sortOrder: 'alphabeticalReverse' });

    const restored = await createRig(VAULT, { config: { fileSortOrder: 'alphabeticalReverse' } });
    expect(restored.rows()[0]).toBe('Projects');
    await restored.view.setState({ sortOrder: 'alphabetical' }, { history: false });
    expect(restored.rows()[0]).toBe('Attachments');
    rig = restored;
  });

  it('follows the vault: created, renamed and deleted entries', async () => {
    rig = await createRig(VAULT);
    rig.vault.add('Aardvark.md');
    await rig.frame();
    expect(rig.rows()).toEqual(['Attachments', 'Projects', 'Aardvark.md', 'Welcome.md', 'Zed.md']);
    const item = rig.view.fileItems['Zed.md'];
    rig.vault.move(rig.vault.getAbstractFileByPath('Zed.md')!, 'Beginning.md');
    await rig.frame();
    expect(rig.rows()).toEqual(['Attachments', 'Projects', 'Aardvark.md', 'Beginning.md', 'Welcome.md']);
    // The same row object and element, at its new path.
    expect(rig.view.fileItems['Beginning.md']).toBe(item);
    expect(rig.view.fileItems['Zed.md']).toBeUndefined();
    expect(rig.row('Beginning.md').textContent).toBe('Beginning');
    rig.vault.remove(rig.vault.getAbstractFileByPath('Projects')!);
    await rig.frame();
    expect(rig.rows()).toEqual(['Attachments', 'Aardvark.md', 'Beginning.md', 'Welcome.md']);
  });

  it('exposes rows by path for plugins (`fileItems`)', async () => {
    rig = await createRig(VAULT);
    const items = rig.view.fileItems;
    expect(Object.keys(items).sort()).toEqual(['Attachments', 'Attachments/pic.png', 'Projects', 'Projects/Alpha.md', 'Projects/Beta.md', 'Projects/Deep', 'Projects/Deep/Gamma.md', 'Welcome.md', 'Zed.md']);
    const item = items['Projects/Alpha.md'] as any;
    expect(item.file.path).toBe('Projects/Alpha.md');
    expect(item.selfEl.getAttribute('data-path')).toBe('Projects/Alpha.md');
    expect(item.titleEl).toBe(item.selfEl);
    expect(item.titleInnerEl).toBe(item.innerEl);
    expect('Welcome.md' in items).toBe(true);
    expect('Nope.md' in items).toBe(false);
    (items.Projects as any).setCollapsed(false);
    expect(rig.rows()).toContain('Projects/Alpha.md');
  });

  it('selects with Alt and Shift and keeps the selection out of the open action', async () => {
    rig = await createRig(VAULT);
    click(rig.row('Welcome.md'), { altKey: true });
    click(rig.row('Zed.md'), { altKey: true });
    expect(rig.view.selectedFiles().map((file) => file.path)).toEqual(['Welcome.md', 'Zed.md']);
    expect(rig.row('Zed.md').getAttribute('aria-selected')).toBe('true');
    // While a selection is being built, Mod-click adds and removes rows instead of opening tabs.
    const mod = Platform.isMacOS ? { metaKey: true } : { ctrlKey: true };
    click(rig.row('Projects'), mod);
    expect(rig.view.selectedFiles().map((file) => file.path)).toEqual(['Projects', 'Welcome.md', 'Zed.md']);
    click(rig.row('Projects'), mod);
    expect(rig.view.selectedFiles().map((file) => file.path)).toEqual(['Welcome.md', 'Zed.md']);
    click(rig.row('Zed.md'), { altKey: true });
    click(rig.row('Zed.md'), { altKey: true });
    click(rig.row('Attachments'), { shiftKey: true });
    expect(rig.view.selectedFiles().map((file) => file.path)).toEqual(['Attachments', 'Projects', 'Welcome.md', 'Zed.md']);
    expect(rig.opened).toEqual([]);
    click(rig.row('Welcome.md'));
    expect(rig.view.selectedFiles()).toEqual([]);
  });

  it('is driven by the keyboard: arrows, fold, open, select, rename, delete', async () => {
    rig = await createRig(VAULT);
    const view = rig.view;
    // Focus by keyboard lands on the first row; the arrow moves on from there.
    key(view, 'ArrowDown');
    expect(rig.row('Projects').classList.contains('has-focus')).toBe(true);
    expect(rig.row('Attachments').classList.contains('has-focus')).toBe(false);
    expect(view.filesEl.getAttribute('aria-activedescendant')).toBe(rig.row('Projects').id);
    key(view, 'ArrowRight');
    expect(rig.rows()).toContain('Projects/Alpha.md');
    key(view, 'ArrowRight');
    expect(rig.row('Projects/Deep').classList.contains('has-focus')).toBe(true);
    key(view, 'ArrowLeft');
    expect(rig.row('Projects').classList.contains('has-focus')).toBe(true);
    key(view, 'ArrowLeft');
    expect(rig.rows()).not.toContain('Projects/Alpha.md');
    key(view, 'End');
    key(view, 'Enter');
    expect(rig.opened).toEqual([['Zed.md', false]]);
    key(view, 'ArrowUp', { shiftKey: true });
    expect(view.selectedFiles().map((file) => file.path)).toEqual(['Welcome.md', 'Zed.md']);
    key(view, 'Escape');
    expect(view.selectedFiles()).toEqual([]);
    key(view, 'Home');
    expect(rig.row('Attachments').classList.contains('has-focus')).toBe(true);
    key(view, 'End');
    key(view, 'F2');
    expect(rig.row('Zed.md').classList.contains('is-being-renamed')).toBe(true);
    // Keys typed into the name are text: the tree's handlers stand aside.
    const field = rig.row('Zed.md').querySelector('.tree-item-inner') as HTMLElement;
    const typed = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true });
    Object.defineProperty(typed, 'target', { value: field });
    expect((view.scope as any).handleKey(typed, { key: 'Delete', vkey: 'Delete', modifiers: '' })).toBeUndefined();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await rig.frame();
    expect(rig.row('Zed.md').classList.contains('is-being-renamed')).toBe(false);
    key(view, 'Delete');
    await rig.frame();
    expect(rig.vault.trashed).toEqual(['Zed.md']);
    expect(rig.rows()).not.toContain('Zed.md');
    expect(rig.row('Welcome.md').classList.contains('has-focus')).toBe(true);
  });

  it('renames in place: Enter keeps the name, the extension stays, Escape drops the edit', async () => {
    rig = await createRig(VAULT);
    const file = rig.vault.getAbstractFileByPath('Welcome.md')!;
    rig.view.startRename(file);
    const row = rig.row('Welcome.md');
    const field = row.querySelector('.tree-item-inner') as HTMLElement;
    expect(row.classList.contains('is-being-renamed')).toBe(true);
    expect(field.getAttribute('contenteditable')).toBe('true');
    expect(row.hasAttribute('draggable')).toBe(false);
    field.textContent = 'Hello there';
    // A change in the vault while typing does not touch the text.
    rig.vault.add('Another.md');
    await rig.frame();
    expect(field.textContent).toBe('Hello there');
    expect(row.classList.contains('is-being-renamed')).toBe(true);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await rig.frame();
    expect(rig.vault.renames).toEqual([['Welcome.md', 'Hello there.md']]);
    expect(rig.row('Hello there.md').classList.contains('is-being-renamed')).toBe(false);
    expect(rig.row('Hello there.md').getAttribute('draggable')).toBe('true');
    expect(field.hasAttribute('contenteditable')).toBe(false);

    rig.view.startRename(file);
    field.textContent = 'Dropped';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await rig.frame();
    expect(rig.vault.renames).toHaveLength(1);
    expect(field.textContent).toBe('Hello there');
  });

  it('keeps the typed text and says why when a name cannot be used', async () => {
    rig = await createRig(VAULT);
    rig.view.startRename(rig.vault.getAbstractFileByPath('Welcome.md')!);
    const field = rig.row('Welcome.md').querySelector('.tree-item-inner') as HTMLElement;
    for (const [typed, reason] of [['a/b', /characters/], ['zed', /already/], ['', /empty/]] as const) {
      field.textContent = typed;
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await rig.frame();
      expect(rig.row('Welcome.md').classList.contains('is-being-renamed')).toBe(true);
      expect(field.textContent).toBe(typed);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(String((Notice as any).messages.at(-1))).toMatch(reason);
    }
    expect(rig.vault.renames).toEqual([]);
    // A change of case only is a rename, not a clash with itself.
    field.textContent = 'WELCOME';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await rig.frame();
    expect(rig.vault.renames).toEqual([['Welcome.md', 'WELCOME.md']]);
  });

  it('gives the old name back, with the reason, when the field is left with a name that cannot be used', async () => {
    rig = await createRig(VAULT);
    rig.view.startRename(rig.vault.getAbstractFileByPath('Welcome.md')!);
    const row = rig.row('Welcome.md');
    const field = row.querySelector('.tree-item-inner') as HTMLElement;
    field.textContent = 'zed';
    field.dispatchEvent(new FocusEvent('blur'));
    await rig.frame();
    // No Escape key is needed to get out (a phone has none).
    expect(row.classList.contains('is-being-renamed')).toBe(false);
    expect(field.textContent).toBe('Welcome');
    expect(field.hasAttribute('contenteditable')).toBe(false);
    expect(String((Notice as any).messages.at(-1))).toMatch(/already/);
    expect(rig.vault.renames).toEqual([]);

    // Leaving with a good name keeps it; leaving an emptied field changes nothing.
    rig.view.startRename(rig.vault.getAbstractFileByPath('Welcome.md')!);
    field.textContent = 'Kept on leaving';
    field.dispatchEvent(new FocusEvent('blur'));
    await rig.frame();
    expect(rig.vault.renames).toEqual([['Welcome.md', 'Kept on leaving.md']]);
    rig.view.startRename(rig.vault.getAbstractFileByPath('Kept on leaving.md')!);
    field.textContent = '   ';
    field.dispatchEvent(new FocusEvent('blur'));
    await rig.frame();
    expect(rig.vault.renames).toHaveLength(1);
    expect(field.textContent).toBe('Kept on leaving');
  });

  it('ends one edit cleanly when another starts, and still applies what was typed', async () => {
    rig = await createRig(VAULT);
    const welcome = rig.vault.getAbstractFileByPath('Welcome.md')!;
    const zed = rig.vault.getAbstractFileByPath('Zed.md')!;
    rig.view.startRename(welcome);
    const first = rig.row('Welcome.md');
    (first.querySelector('.tree-item-inner') as HTMLElement).textContent = 'First edit';
    rig.view.startRename(zed);
    // The first row is a plain row again at once; the second one is being edited.
    expect(first.classList.contains('is-being-renamed')).toBe(false);
    expect(first.querySelector('.tree-item-inner')!.hasAttribute('contenteditable')).toBe(false);
    expect(first.getAttribute('draggable')).toBe('true');
    expect(rig.row('Zed.md').classList.contains('is-being-renamed')).toBe(true);
    await rig.frame();
    expect(rig.vault.renames).toEqual([['Welcome.md', 'First edit.md']]);
    // Its label follows the vault again.
    expect(rig.row('First edit.md').textContent).toBe('First edit');
    const second = rig.row('Zed.md').querySelector('.tree-item-inner') as HTMLElement;
    second.textContent = 'Second edit';
    second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await rig.frame();
    expect(rig.vault.renames).toEqual([
      ['Welcome.md', 'First edit.md'],
      ['Zed.md', 'Second edit.md'],
    ]);
    expect(rig.view.containerEl.querySelectorAll('.is-being-renamed')).toHaveLength(0);

    // Two presses of "New note" in a row make one note, not two half-started edits.
    const both = [rig.view.createNote(null), rig.view.createNote(null)];
    await Promise.all(both);
    expect(rig.rows().filter((path) => path.startsWith('Untitled'))).toEqual(['Untitled.md']);
    expect(rig.view.containerEl.querySelectorAll('.is-being-renamed')).toHaveLength(1);
  });

  it('asks once per move whether links should follow, also when two moves overlap, and leaves the file manager as it was', async () => {
    rig = await createRig(['In/a1.md', 'In/a2.md', 'In/b1.md', 'In/b2.md', 'In/b3.md', 'In/c.md', 'X/', 'Y/', 'Home.md']);
    const get = (path: string): O.TAbstractFile => rig.vault.getAbstractFileByPath(path)!;
    const home = get('Home.md');
    rig.vault.texts.set(home, '[[In/a1]] [[In/a2]] [[In/b1]] [[In/b2]] [[In/b3]] [[In/c]]');
    const answers: LinkUpdateChoice[] = ['never', 'once', 'once'];
    class AskingManager extends FileManager {
      asked = 0;
      async confirmLinkUpdate(): Promise<LinkUpdateChoice> {
        this.asked++;
        const answer = answers.shift() ?? 'never';
        await new Promise((resolve) => setTimeout(resolve, 0));
        return answer;
      }
      notify(): void {}
    }
    const manager = new AskingManager(rig.app);
    rig.app.fileManager = manager;
    // The second move starts while the first one is still running.
    const first = rig.actions.move([get('In/a1.md'), get('In/a2.md')], get('X') as O.TFolder);
    const second = rig.actions.move([get('In/b1.md'), get('In/b2.md'), get('In/b3.md')], get('Y') as O.TFolder);
    await Promise.all([first, second]);
    expect(rig.rows()).toEqual(['In', 'X', 'Y', 'Home.md']);
    expect(manager.asked).toBe(2);
    // Each move kept its own answer: the links follow the second one only.
    expect(rig.vault.texts.get(home)).toBe('[[In/a1]] [[In/a2]] [[b1]] [[b2]] [[b3]] [[In/c]]');
    // The file manager is as it was: its own method, not a leftover of a move.
    expect(Object.prototype.hasOwnProperty.call(manager, 'confirmLinkUpdate')).toBe(false);
    // A rename after the moves is asked about on its own.
    expect(await rig.actions.rename(get('In/c.md'), 'd')).toBeNull();
    expect(manager.asked).toBe(3);
    expect(rig.vault.texts.get(home)).toBe('[[In/a1]] [[In/a2]] [[b1]] [[b2]] [[b3]] [[d]]');
  });

  it('creates a note and a folder with the name being edited, and opens the note once it is named', async () => {
    rig = await createRig(VAULT);
    await rig.view.createNote(null);
    expect(rig.rows()).toContain('Untitled.md');
    const row = rig.row('Untitled.md');
    expect(row.classList.contains('is-being-renamed')).toBe(true);
    expect(rig.opened).toEqual([]);
    const field = row.querySelector('.tree-item-inner') as HTMLElement;
    field.textContent = 'First note';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await rig.frame();
    expect(rig.vault.renames).toEqual([['Untitled.md', 'First note.md']]);
    expect(rig.opened).toEqual([['First note.md', false]]);

    await rig.view.createFolder(rig.vault.getAbstractFileByPath('Projects'));
    expect(rig.rows()).toContain('Projects/Untitled');
    expect(rig.row('Projects/Untitled').classList.contains('is-being-renamed')).toBe(true);
  });

  it('offers the file menu to plugins (`file-menu`, `files-menu`) with the explorer as the source', async () => {
    rig = await createRig(VAULT);
    const seen: unknown[][] = [];
    rig.app.workspace.on('file-menu', (menu: O.Menu, file: O.TAbstractFile, source: string, leaf: unknown) => {
      seen.push(['file-menu', menu instanceof Menu, file.path, source, leaf === rig.view.leaf]);
      menu.addItem((item) => item.setTitle('From a plugin').setSection('action'));
    });
    rig.app.workspace.on('files-menu', (menu: O.Menu, files: O.TAbstractFile[], source: string) => {
      seen.push(['files-menu', files.map((file) => file.path), source]);
      menu.addItem((item) => item.setTitle('Plugin on many'));
    });
    rig.row('Projects').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(seen).toEqual([['file-menu', true, 'Projects', MENU_SOURCE, true]]);
    expect(menuTitles()).toEqual(['New note', 'New folder', 'Make a copy', 'Move folder to…', 'From a plugin', 'Copy path', 'Rename…', 'Delete']);
    document.querySelector('.menu')?.remove();

    rig.row('Welcome.md').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(menuTitles()).toEqual(['Open in new tab', 'Open to the right', 'Make a copy', 'Move file to…', 'From a plugin', 'Copy path', 'Download', 'Rename…', 'Delete']);

    click(rig.row('Welcome.md'), { altKey: true });
    click(rig.row('Zed.md'), { altKey: true });
    rig.row('Zed.md').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    expect(seen.at(-1)).toEqual(['files-menu', ['Welcome.md', 'Zed.md'], MENU_SOURCE]);
    expect(menuTitles()).toEqual(['Move 2 items to…', 'Plugin on many', 'Delete 2 items']);
  });

  it('moves the dragged rows into the folder that was highlighted, and nowhere when the drop is not possible', async () => {
    rig = await createRig(VAULT);
    const view = rig.view;
    const drag = (type: string, target: Element): DragEvent => {
      const evt = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(evt, 'dataTransfer', { value: { types: [], dropEffect: 'none' } });
      Object.defineProperty(evt, 'clientY', { value: 200 });
      target.dispatchEvent(evt);
      return evt;
    };
    const zed = rig.vault.getAbstractFileByPath('Zed.md') as O.TFile;
    rig.app.dragManager.draggable = { type: 'file', file: zed };
    // Over its own folder (the root): nothing would move, so nothing is highlighted.
    expect(drag('dragover', rig.row('Welcome.md')).defaultPrevented).toBe(false);
    expect(view.filesEl.classList.contains('is-being-dragged-over')).toBe(false);
    const over = drag('dragover', rig.row('Projects'));
    expect(over.defaultPrevented).toBe(true);
    expect(rig.row('Projects').classList.contains('is-being-dragged-over')).toBe(true);
    expect(rig.row('Projects').parentElement?.classList.contains('is-being-dragged-over')).toBe(true);
    drag('drop', rig.row('Projects'));
    await rig.frame();
    expect(rig.vault.renames).toEqual([['Zed.md', 'Projects/Zed.md']]);
    expect(rig.row('Projects').classList.contains('is-being-dragged-over')).toBe(false);

    // A folder cannot go into itself or below itself.
    click(rig.row('Projects'));
    const projects = rig.vault.getAbstractFileByPath('Projects') as O.TFolder;
    rig.app.dragManager.draggable = { type: 'folder', file: projects };
    expect(drag('dragover', rig.row('Projects/Deep')).defaultPrevented).toBe(false);
    expect(drag('dragover', rig.row('Projects/Alpha.md')).defaultPrevented).toBe(false);
    drag('drop', rig.row('Projects/Deep'));
    await rig.frame();
    expect(rig.vault.renames).toHaveLength(1);

    // A file row stands for its folder; the selection travels together.
    rig.app.dragManager.draggable = { type: 'files', files: [rig.vault.getAbstractFileByPath('Welcome.md'), rig.vault.getAbstractFileByPath('Projects/Zed.md')] };
    drag('dragover', rig.row('Attachments'));
    drag('drop', rig.row('Attachments'));
    await rig.frame();
    expect(rig.vault.renames.slice(1)).toEqual([
      ['Welcome.md', 'Attachments/Welcome.md'],
      ['Projects/Zed.md', 'Attachments/Zed.md'],
    ]);
    expect(rig.vault.getAbstractFileByPath('Attachments/Zed.md')).toBeInstanceOf(TFile);
  });

  it('renders only the rows near the viewport of a very large folder and keeps the total height', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => `Big/note ${i}.md`);
    rig = await createRig(many.concat(['After.md']), { storage: { 'file-explorer-unfold': ['Big'] } });
    const view = rig.view;
    expect(view.layout.length).toBe(5002);
    const count = view.filesEl.querySelectorAll('.tree-item-self').length;
    expect(count).toBeGreaterThan(20);
    expect(count).toBeLessThan(120);
    const big = rig.row('Big').nextElementSibling as HTMLElement;
    const sizer = big.firstElementChild as HTMLElement;
    // 28px per row where nothing can be measured.
    expect(big.style.minHeight).toBe(`${5000 * 28}px`);
    expect(sizer.style.height).toBe('');
    expect((view.filesEl.firstElementChild as HTMLElement).style.minHeight).toBe(`${5002 * 28}px`);

    // Scrolled far down: other rows, the skipped ones stood in for by the sizer.
    Object.defineProperty(view.filesEl, 'scrollTop', { value: 2000 * 28, writable: true });
    // No layout here: the tree's place on screen is stated by hand.
    (view.filesEl.firstElementChild as HTMLElement).getBoundingClientRect = () => ({ top: -2000 * 28 }) as DOMRect;
    view.filesEl.dispatchEvent(new Event('scroll'));
    await rig.frame();
    const shown = rig.rows();
    expect(shown[0]).toBe('Big');
    expect(shown.length).toBeLessThan(120);
    const firstIndex = view.layout.indexOf(rig.vault.getAbstractFileByPath(shown[1]!));
    expect(firstIndex).toBe(2000 - 12);
    expect(sizer.style.height).toBe(`${(firstIndex - 1) * 28}px`);
    expect(shown).not.toContain('After.md');
  });
});

describe('files dropped from the desktop', () => {
  const dropped = (relativePath: string, size: number = 3): { relativePath: string; file: File } => {
    const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
    return { relativePath, file: new File([new Uint8Array(size)], name) };
  };

  it('puts a dropped folder into the folder that is already there under another case', async () => {
    rig = await createRig(['photos/old.jpg', 'Welcome.md']);
    const created = await rig.actions.upload([dropped('Photos/IMG_1.jpg'), dropped('Photos/IMG_2.jpg')], rig.vault.root);
    expect(created.map((file) => file.path)).toEqual(['photos/IMG_1.jpg', 'photos/IMG_2.jpg']);
    expect(rig.vault.getAbstractFileByPath('Photos')).toBeNull();
    expect((Notice as any).messages).toEqual(['Uploaded 2 files to Vault root.']);
  });

  it('does not read a file larger than the server takes, and uploads the rest of the drop', async () => {
    rig = await createRig(['Welcome.md']);
    const read = vi.fn(async () => new ArrayBuffer(0));
    const huge = { relativePath: 'Videos/huge.mov', file: { name: 'huge.mov', size: 512 * 1024 * 1024 + 1, arrayBuffer: read } as unknown as File };
    const created = await rig.actions.upload([huge, dropped('small.png')], rig.vault.root);
    expect(read).not.toHaveBeenCalled();
    expect(created.map((file) => file.path)).toEqual(['small.png']);
    // Nothing is left behind for the file that was refused.
    expect(rig.vault.getAbstractFileByPathInsensitive('Videos')).toBeNull();
    expect((Notice as any).messages).toEqual(['“huge.mov” was not uploaded: it is larger than 512 MB.', 'Uploaded “small.png” to Vault root.']);
  });
});
