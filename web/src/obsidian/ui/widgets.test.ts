import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApp, press, tree, type FakeApp } from './testing';
import { TreeItem, confirm, createClickableIcon, createTreeItem, prompt } from './widgets';

let fake: FakeApp;
beforeEach(() => {
  fake = fakeApp();
});
afterEach(() => {
  fake.stop();
  document.body.empty();
});

const dialog = (): HTMLElement => document.body.querySelector('.modal-container .modal') as HTMLElement;
const buttons = (): HTMLButtonElement[] => Array.from(dialog().querySelectorAll('.modal-button-container button'));

describe('confirm', () => {
  it('resolves true for the confirming button and false for every dismissal', async () => {
    let answer = confirm(fake.app, { title: 'Delete note', message: 'This cannot be undone.', cta: 'Delete', warning: true });
    expect(document.body.querySelector('.modal-container.mod-confirmation')).not.toBeNull();
    expect(dialog().querySelector('.modal-title')?.textContent).toBe('Delete note');
    expect(dialog().querySelector('.modal-content')?.textContent).toBe('This cannot be undone.');
    const [remove, cancel] = buttons();
    expect(remove?.textContent).toBe('Delete');
    expect(remove?.classList.contains('mod-warning')).toBe(true);
    expect(cancel?.className).toBe('mod-cancel');
    expect(document.activeElement).toBe(remove);
    remove?.click();
    expect(await answer).toBe(true);
    expect(document.body.querySelector('.modal-container')).toBeNull();

    answer = confirm(fake.app, { title: 'Sure?' });
    expect(buttons()[0]?.classList.contains('mod-cta')).toBe(true);
    buttons()[1]?.click();
    expect(await answer).toBe(false);

    answer = confirm(fake.app, { title: 'Sure?' });
    press('Escape');
    expect(await answer).toBe(false);
  });
});

describe('prompt', () => {
  it('resolves the text on Enter or the button, null when dismissed', async () => {
    let answer = prompt(fake.app, { title: 'Rename', value: 'Old name', placeholder: 'Name' });
    const field = (): HTMLInputElement => dialog().querySelector('input.modal-prompt-input') as HTMLInputElement;
    expect(field().value).toBe('Old name');
    expect(field().placeholder).toBe('Name');
    expect(document.activeElement).toBe(field());
    field().value = 'New name';
    press('Enter');
    expect(await answer).toBe('New name');
    expect(document.body.querySelector('.modal-container')).toBeNull();

    answer = prompt(fake.app, { title: 'Rename', cta: 'Save' });
    field().value = 'By button';
    expect(buttons()[0]?.textContent).toBe('Save');
    buttons()[0]?.click();
    expect(await answer).toBe('By button');

    answer = prompt(fake.app, { title: 'Rename', value: 'x' });
    press('Escape');
    expect(await answer).toBeNull();

    answer = prompt(fake.app, { title: 'Rename', value: 'x' });
    buttons()[1]?.click();
    expect(await answer).toBeNull();
  });

  it('validate keeps the dialog open and shows the problem', async () => {
    const answer = prompt(fake.app, { title: 'New folder', validate: (value) => (value.includes('/') ? 'No slashes.' : null) });
    const field = dialog().querySelector('input') as HTMLInputElement;
    field.value = 'a/b';
    press('Enter');
    expect(document.body.querySelector('.modal-container')).not.toBeNull();
    const error = dialog().querySelector('.modal-prompt-error') as HTMLElement;
    expect(error.textContent).toBe('No slashes.');
    expect(error.isShown() || error.style.display !== 'none').toBe(true);
    buttons()[0]?.click();
    expect(document.body.querySelector('.modal-container')).not.toBeNull();
    field.value = 'ab';
    field.dispatchEvent(new Event('input'));
    expect(error.style.display).toBe('none');
    buttons()[0]?.click();
    expect(await answer).toBe('ab');
  });
});

describe('createClickableIcon', () => {
  it('div.clickable-icon[aria-label] > svg, reachable by keyboard', () => {
    const onClick = vi.fn();
    const el = createClickableIcon(document.body, { icon: 'lucide-plus', label: 'New note', cls: 'nav-action-button extra', onClick, tooltip: { placement: 'bottom' } });
    expect(tree(el)).toBe('div.clickable-icon.nav-action-button.extra\n  svg.svg-icon.lucide-plus');
    expect(el.parentElement).toBe(document.body);
    expect(el.getAttribute('aria-label')).toBe('New note');
    expect(el.getAttribute('data-tooltip-position')).toBe('bottom');
    expect(el.getAttribute('tabindex')).toBe('0');
    expect(el.getAttribute('role')).toBe('button');
    el.click();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(onClick).toHaveBeenCalledTimes(2);
    el.setAttribute('aria-disabled', 'true');
    el.click();
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('button and span variants, prepend, detached', () => {
    const host = document.body.createDiv();
    host.createSpan();
    const button = createClickableIcon(host, { icon: 'lucide-x', label: 'Close', tag: 'button', prepend: true });
    expect(button.tagName).toBe('BUTTON');
    expect((button as HTMLButtonElement).type).toBe('button');
    expect(button.hasAttribute('role')).toBe(false);
    expect(host.firstElementChild).toBe(button);
    const span = createClickableIcon(null, { icon: 'lucide-x', label: 'Close', tag: 'span' });
    expect(span.tagName).toBe('SPAN');
    expect(span.parentElement).toBeNull();
  });
});

describe('createTreeItem', () => {
  it('a leaf row: .tree-item > .tree-item-self > .tree-item-inner', () => {
    const onClick = vi.fn();
    const item = createTreeItem(document.body, { text: 'Note', cls: 'nav-file', selfCls: 'nav-file-title tappable', innerCls: 'nav-file-title-content', onClick });
    expect(item).toBeInstanceOf(TreeItem);
    expect(tree(item.el)).toBe(
      ['div.tree-item.nav-file', '  div.tree-item-self.is-clickable.nav-file-title.tappable', '    div.tree-item-inner.nav-file-title-content'].join('\n'),
    );
    expect(item.innerEl.textContent).toBe('Note');
    expect(item.childrenEl).toBeNull();
    expect(item.iconEl).toBeNull();
    item.selfEl.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    item.setActive(true);
    expect(item.selfEl.classList.contains('is-active')).toBe(true);
    // Folding a leaf does nothing.
    item.setCollapsed(true);
    expect(item.el.classList.contains('is-collapsed')).toBe(false);
  });

  it('a collapsible row: fold arrow, children, is-collapsed on the item and on the arrow', () => {
    const onToggle = vi.fn();
    const onClick = vi.fn();
    const folder = createTreeItem(document.body, {
      text: 'Folder',
      collapsible: true,
      cls: 'nav-folder',
      selfCls: 'nav-folder-title',
      childrenCls: 'nav-folder-children',
      flair: '3',
      onToggle,
      onClick,
    });
    expect(tree(folder.el)).toBe(
      [
        'div.tree-item.nav-folder',
        '  div.tree-item-self.is-clickable.nav-folder-title.mod-collapsible',
        '    div.tree-item-icon.collapse-icon',
        '      svg.svg-icon.right-triangle',
        '    div.tree-item-inner',
        '    div.tree-item-flair-outer',
        '      span.tree-item-flair',
        '  div.tree-item-children.nav-folder-children',
      ].join('\n'),
    );
    const child = folder.addChild({ text: 'Child' });
    expect(child.el.parentElement).toBe(folder.childrenEl);

    // The arrow toggles without counting as a click on the row.
    (folder.iconEl as HTMLElement).click();
    expect(folder.collapsed).toBe(true);
    expect(folder.el.classList.contains('is-collapsed')).toBe(true);
    expect(folder.iconEl?.classList.contains('is-collapsed')).toBe(true);
    expect(folder.childrenEl?.style.display).toBe('none');
    expect(folder.selfEl.getAttribute('aria-expanded')).toBe('false');
    expect(onToggle).toHaveBeenLastCalledWith(true, folder);
    expect(onClick).not.toHaveBeenCalled();

    folder.toggle();
    expect(folder.collapsed).toBe(false);
    expect(folder.childrenEl?.style.display).toBe('');
    expect(onToggle).toHaveBeenCalledTimes(2);
    // Restoring saved state is silent.
    folder.setCollapsed(true, true);
    expect(onToggle).toHaveBeenCalledTimes(2);

    folder.setFlair('7');
    expect(folder.flairEl?.textContent).toBe('7');
    folder.setFlair(null);
    expect(folder.el.querySelector('.tree-item-flair-outer')).toBeNull();
  });

  it('starts collapsed when asked, and section headers toggle on a row click', () => {
    const header = createTreeItem(null, { text: 'Linked mentions', collapsible: true, collapsed: true, toggleOnRowClick: true });
    expect(header.el.className).toBe('tree-item is-collapsed');
    expect(header.el.parentElement).toBeNull();
    header.selfEl.click();
    expect(header.collapsed).toBe(false);
  });

  it('a row with an icon and no fold arrow', () => {
    const item = createTreeItem(document.body, { text: 'Link', icon: 'lucide-link', clickable: false });
    expect(tree(item.el)).toBe(['div.tree-item', '  div.tree-item-self', '    div.tree-item-icon', '      svg.svg-icon.lucide-link', '    div.tree-item-inner'].join('\n'));
  });
});
