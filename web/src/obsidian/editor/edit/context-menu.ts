// The editor's context menu (design/compat/editor.md §3.4): host items, then the workspace
// `editor-menu` event, then the component's `onMenu` hook, then the menu is shown.
import type * as O from 'obsidian';
import { anyPhase } from '../../internal';
import { Menu } from '../../ui/menu';
import { t } from '../strings';
import type { BaseEditor } from './base-editor';

/** Section ids, in display order. */
export const EDITOR_MENU_SECTIONS = [
  'title',
  'correction',
  'spellcheck',
  'open',
  'selection',
  'action',
  'clipboard',
  'selection-link',
  'selection.format',
  'selection.paragraph',
  'selection.insert',
  'info.copy',
];

type Item = O.MenuItem & { setSubmenu?(): O.Menu };

function exec(host: BaseEditor, id: string): () => void {
  return () => {
    const commands = (host.app as unknown as { commands?: { executeCommandById(id: string): boolean } }).commands;
    host.editor.focus();
    commands?.executeCommandById(id);
  };
}

function submenu(menu: O.Menu, section: string, title: string, icon: string, fill: (sub: O.Menu) => void): void {
  menu.addItem((item) => {
    const it = item as Item;
    it.setSection(section).setTitle(title).setIcon(icon);
    // Submenus are an undocumented menu feature; without them the entries go into the menu itself.
    const sub = typeof it.setSubmenu == 'function' ? it.setSubmenu() : null;
    if (sub) fill(sub);
  });
}

/** Builds and shows the menu. Returns whether the event was handled. */
export function showEditorMenu(host: BaseEditor, evt: MouseEvent): boolean {
  let menu: O.Menu;
  try {
    menu = new Menu();
  } catch {
    // No menu implementation available: leave the browser's own menu alone.
    return false;
  }
  try {
    (menu as unknown as { addSections?(sections: string[]): unknown }).addSections?.(EDITOR_MENU_SECTIONS);
    const { editor } = host;
    const hasSelection = editor.somethingSelected();
    const token = editor.getClickableTokenAt(editor.posAtMouse(evt) ?? editor.getCursor());

    if (token && (token.type == 'internal-link' || token.type == 'external-link')) {
      menu.addItem((item) => item.setSection('open').setTitle(t('menu.open-link')).setIcon('lucide-file').onClick(exec(host, 'editor:follow-link')));
      if (token.type == 'internal-link') {
        menu.addItem((item) => item.setSection('open').setTitle(t('menu.open-link-new-tab')).setIcon('lucide-file-plus').onClick(exec(host, 'editor:open-link-in-new-leaf')));
        menu.addItem((item) => item.setSection('open').setTitle(t('menu.open-link-split')).setIcon('lucide-separator-vertical').onClick(exec(host, 'editor:open-link-in-new-split')));
      }
    }

    menu.addItem((item) => item.setSection('selection-link').setTitle(t('menu.add-link')).setIcon('lucide-link').onClick(exec(host, 'editor:insert-wikilink')));
    menu.addItem((item) => item.setSection('selection-link').setTitle(t('menu.add-external-link')).setIcon('lucide-link-2').onClick(exec(host, 'editor:insert-link')));

    submenu(menu, 'selection.format', t('menu.format'), 'lucide-type', (sub) => {
      const add = (section: string, key: Parameters<typeof t>[0], icon: string, id: string): void => {
        sub.addItem((item) => item.setSection(section).setTitle(t(key)).setIcon(icon).onClick(exec(host, id)));
      };
      add('selection.format.basic', 'menu.bold', 'lucide-bold', 'editor:toggle-bold');
      add('selection.format.basic', 'menu.italic', 'lucide-italic', 'editor:toggle-italics');
      add('selection.format.basic', 'menu.strikethrough', 'lucide-strikethrough', 'editor:toggle-strikethrough');
      add('selection.format.basic', 'menu.highlight', 'lucide-highlighter', 'editor:toggle-highlight');
      add('selection.format.advanced', 'menu.code', 'lucide-code-2', 'editor:toggle-code');
      add('selection.format.advanced', 'menu.math', 'lucide-sigma', 'editor:toggle-inline-math');
      add('selection.format.advanced', 'menu.comment', 'lucide-percent', 'editor:toggle-comments');
      add('selection.format.danger', 'menu.clear-formatting', 'lucide-eraser', 'editor:clear-formatting');
    });

    submenu(menu, 'selection.paragraph', t('menu.paragraph'), 'lucide-pilcrow', (sub) => {
      const add = (section: string, title: string, icon: string, id: string): void => {
        sub.addItem((item) => item.setSection(section).setTitle(title).setIcon(icon).onClick(exec(host, id)));
      };
      add('selection.paragraph.list', t('menu.bullet-list'), 'lucide-list', 'editor:toggle-bullet-list');
      add('selection.paragraph.list', t('menu.numbered-list'), 'lucide-list-ordered', 'editor:toggle-numbered-list');
      add('selection.paragraph.list', t('menu.task-list'), 'lucide-check-square', 'editor:toggle-checklist-status');
      for (let level = 1; level <= 6; level++) {
        add('selection.paragraph.heading', t('menu.heading', { level }), `lucide-heading-${level}`, `editor:set-heading-${level}`);
      }
      add('selection.paragraph.heading', t('menu.body'), 'lucide-type', 'editor:set-heading-0');
      add('selection.paragraph.block', t('menu.quote'), 'lucide-quote', 'editor:toggle-blockquote');
    });

    submenu(menu, 'selection.insert', t('menu.insert'), 'lucide-plus-circle', (sub) => {
      const add = (section: string, key: Parameters<typeof t>[0], icon: string, id: string): void => {
        sub.addItem((item) => item.setSection(section).setTitle(t(key)).setIcon(icon).onClick(exec(host, id)));
      };
      add('selection.insert.basic', 'menu.footnote', 'lucide-file-signature', 'editor:insert-footnote');
      add('selection.insert.basic', 'menu.table', 'lucide-table', 'editor:insert-table');
      add('selection.insert.basic', 'menu.callout', 'lucide-quote', 'editor:insert-callout');
      add('selection.insert.basic', 'menu.horizontal-rule', 'lucide-minus', 'editor:insert-horizontal-rule');
      add('selection.insert.advanced', 'menu.code-block', 'lucide-code-2', 'editor:insert-codeblock');
      add('selection.insert.advanced', 'menu.math-block', 'lucide-sigma-square', 'editor:insert-mathblock');
    });

    if (hasSelection) {
      menu.addItem((item) => item.setSection('clipboard').setTitle(t('menu.cut')).setIcon('lucide-scissors').onClick(exec(host, 'editor:cut')));
      menu.addItem((item) => item.setSection('clipboard').setTitle(t('menu.copy')).setIcon('lucide-copy').onClick(exec(host, 'editor:copy')));
    }
    menu.addItem((item) => item.setSection('clipboard').setTitle(t('menu.paste')).setIcon('lucide-clipboard').onClick(exec(host, 'editor:paste')));
    menu.addItem((item) =>
      item
        .setSection('selection')
        .setTitle(t('menu.select-all'))
        .setIcon('lucide-text-select')
        .onClick(() => {
          const { cm } = host;
          cm.dispatch({ selection: { anchor: 0, head: cm.state.doc.length } });
          cm.focus();
        }),
    );

    anyPhase(host.app.workspace)?.trigger?.('editor-menu', menu, editor, host.owner);
    host.onMenu(menu);
    menu.showAtMouseEvent(evt);
    evt.preventDefault();
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
}
