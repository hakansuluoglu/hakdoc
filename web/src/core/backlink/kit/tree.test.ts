import { afterEach, describe, expect, it } from 'vitest';
import { asButton, createTreeItem, enableTreeKeyboard, refreshTreeTabStop, setTreeItemCollapsed } from './tree';

function build(): { root: HTMLElement; rows: HTMLElement[]; parent: ReturnType<typeof createTreeItem> } {
  const root = document.body.createDiv();
  const first = createTreeItem(root, { text: 'First' });
  const parent = createTreeItem(root, { text: 'Parent', collapsible: true });
  const child = createTreeItem(parent.childrenEl as HTMLElement, { text: 'Child' });
  const last = createTreeItem(root, { text: 'Last', flair: '3', icon: 'lucide-link' });
  parent.collapseEl?.addEventListener('click', () => setTreeItemCollapsed(parent, !parent.el.classList.contains('is-collapsed')));
  return { root, rows: [first.selfEl, parent.selfEl, child.selfEl, last.selfEl], parent };
}

const key = (el: HTMLElement, name: string): void => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
};

afterEach(() => {
  document.body.empty();
});

describe('tree rows', () => {
  it('builds the row structure every pane shares', () => {
    const { root, rows, parent } = build();
    expect(rows[1]!.className).toBe('tree-item-self is-clickable mod-collapsible');
    expect(parent.collapseEl?.className).toBe('tree-item-icon collapse-icon');
    expect(parent.selfEl.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('.tree-item-children .tree-item-inner')?.textContent).toBe('Child');
    expect(root.querySelector('.tree-item-flair-outer > span.tree-item-flair')?.textContent).toBe('3');
  });

  it('keeps one row in the tab order and moves with the arrow keys', () => {
    const { root, rows } = build();
    const stop = enableTreeKeyboard(root);
    refreshTreeTabStop(root);
    expect(rows.map((row) => row.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
    rows[0]!.focus();
    key(rows[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(rows[1]);
    expect(rows.map((row) => row.getAttribute('tabindex'))).toEqual(['-1', '0', '-1', '-1']);
    key(rows[1]!, 'End');
    expect(document.activeElement).toBe(rows[3]);
    key(rows[3]!, 'Home');
    expect(document.activeElement).toBe(rows[0]);
    stop();
    key(rows[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(rows[0]);
  });

  it('folds with Left, unfolds with Right and skips folded rows', () => {
    const { root, rows, parent } = build();
    enableTreeKeyboard(root);
    rows[1]!.focus();
    key(rows[1]!, 'ArrowLeft');
    expect(parent.el.classList.contains('is-collapsed')).toBe(true);
    expect(rows[1]!.getAttribute('aria-expanded')).toBe('false');
    key(rows[1]!, 'ArrowDown');
    expect(document.activeElement).toBe(rows[3]);
    key(rows[3]!, 'ArrowUp');
    key(rows[1]!, 'ArrowRight');
    expect(parent.el.classList.contains('is-collapsed')).toBe(false);
    key(rows[1]!, 'ArrowRight');
    expect(document.activeElement).toBe(rows[2]);
    // Left on a child goes to its parent.
    key(rows[2]!, 'ArrowLeft');
    expect(document.activeElement).toBe(rows[1]);
  });

  it('activates a row with Enter and Space, and leaves keys typed into a control alone', () => {
    const { root, rows } = build();
    enableTreeKeyboard(root);
    let clicks = 0;
    rows[0]!.addEventListener('click', () => clicks++);
    rows[0]!.focus();
    key(rows[0]!, 'Enter');
    key(rows[0]!, ' ');
    expect(clicks).toBe(2);
    const button = asButton(rows[0]!.createDiv(), 'Do it');
    let pressed = 0;
    button.addEventListener('click', (evt) => {
      evt.stopPropagation();
      pressed++;
    });
    button.focus();
    key(button, 'Enter');
    expect(pressed).toBe(1);
    expect(clicks).toBe(2);
    expect(button.getAttribute('role')).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Do it');
  });

  it('keeps section headers in the tab order when rows take the focus', () => {
    const root = document.body.createDiv();
    const header = asButton(root.createDiv({ cls: 'tree-item-self is-clickable' }), 'Section');
    const row = createTreeItem(root, { text: 'Row' });
    enableTreeKeyboard(root);
    refreshTreeTabStop(root);
    row.selfEl.focus();
    expect(header.getAttribute('tabindex')).toBe('0');
    expect(row.selfEl.getAttribute('tabindex')).toBe('0');
  });
});
