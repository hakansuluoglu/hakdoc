// The built-in `editor:*` commands with their default hotkeys (design/compat/editor.md §9.1).
// Targets are resolved when a command runs, never when it is registered: the active editor, the
// active Markdown view and the managers on `app` all change over time, and plugins patch
// `app.commands.executeCommand` and `leaf.setViewState` in place.
import { addCursorAbove, addCursorBelow } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import type * as O from 'obsidian';
import { Platform } from '../base/platform';
import { anyPhase, asInternal } from '../internal';
import type { AppInternal, CommandInternal } from '../internal';
import { tokenClassNodeProp } from './cm/stream-language';
import { getEditorConfig, type EditorConfig } from './config';
import type { EditorInternal, EditorInternalOnDemand, MarkdownEditorOwner, MarkdownViewInternal } from './internal';
import { MarkdownView } from './markdown-view';

/** English command names, by id without the `editor:` prefix. */
const strings: Record<string, string> = {
  'save-file': 'Save current file',
  'download-attachments': 'Download attachments for current file',
  'follow-link': 'Follow link under cursor',
  'open-link-in-new-leaf': 'Open link under cursor in new tab',
  'open-link-in-new-split': 'Open link under cursor to the right',
  'focus-top': 'Focus on tab group above',
  'focus-bottom': 'Focus on tab group below',
  'focus-left': 'Focus on tab group to the left',
  'focus-right': 'Focus on tab group to the right',
  'rename-heading': 'Rename this heading…',
  'toggle-readable-line-length': 'Toggle readable line length',
  'toggle-line-numbers': 'Toggle line numbers',
  'toggle-source': 'Toggle Live Preview/Source mode',
  'open-search': 'Search current file',
  'open-search-replace': 'Search & replace in current file',
  focus: 'Focus on editor',
  'toggle-fold-properties': 'Toggle fold properties in current file',
  'toggle-fold': 'Toggle fold on the current line',
  'fold-all': 'Fold all headings and lists',
  'unfold-all': 'Unfold all headings and lists',
  'fold-less': 'Fold less',
  'fold-more': 'Fold more',
  'insert-wikilink': 'Add internal link',
  'insert-embed': 'Add embed',
  'insert-link': 'Insert Markdown link',
  'insert-tag': 'Add tag',
  'set-heading': 'Toggle heading',
  'set-heading-0': 'Remove heading',
  'set-heading-n': 'Set as heading {level}',
  'toggle-bold': 'Toggle bold',
  'toggle-italics': 'Toggle italic',
  'toggle-strikethrough': 'Toggle strikethrough',
  'toggle-highlight': 'Toggle highlight',
  'toggle-highlight-color': 'Toggle {color} highlight',
  'toggle-code': 'Toggle code',
  'toggle-inline-math': 'Toggle inline math',
  'toggle-blockquote': 'Toggle blockquote',
  'toggle-comments': 'Toggle comment',
  'clear-formatting': 'Clear formatting',
  'toggle-bullet-list': 'Toggle bullet list',
  'toggle-numbered-list': 'Toggle numbered list',
  'toggle-checklist-status': 'Toggle checkbox status',
  'cycle-list-checklist': 'Cycle bullet/checkbox',
  'insert-callout': 'Insert callout',
  'insert-codeblock': 'Insert code block',
  'insert-horizontal-rule': 'Insert horizontal rule',
  'insert-mathblock': 'Insert math block',
  'insert-table': 'Insert table',
  'insert-footnote': 'Insert footnote',
  'indent-list': 'Indent list item',
  'unindent-list': 'Unindent list item',
  'swap-line-up': 'Move line up',
  'swap-line-down': 'Move line down',
  'attach-file': 'Insert attachment',
  'delete-paragraph': 'Delete paragraph',
  'add-cursor-below': 'Add cursor below',
  'add-cursor-above': 'Add cursor above',
  'toggle-spellcheck': 'Toggle spellcheck',
  'table-row-before': 'Table: Add row before',
  'table-row-after': 'Table: Add row after',
  'table-row-up': 'Table: Move row up',
  'table-row-down': 'Table: Move row down',
  'table-row-copy': 'Table: Duplicate row',
  'table-row-delete': 'Table: Delete row',
  'table-col-before': 'Table: Add column before',
  'table-col-after': 'Table: Add column after',
  'table-col-left': 'Table: Move column left',
  'table-col-right': 'Table: Move column right',
  'table-col-copy': 'Table: Duplicate column',
  'table-col-delete': 'Table: Delete column',
  'table-col-align-left': 'Table: Align left',
  'table-col-align-center': 'Table: Align center',
  'table-col-align-right': 'Table: Align right',
  'context-menu': 'Show context menu under cursor',
  undo: 'Undo',
  redo: 'Redo',
  'move-caret-up': 'Move caret up',
  'move-caret-down': 'Move caret down',
  'move-caret-left': 'Move caret left',
  'move-caret-right': 'Move caret right',
  'go-start': 'Go to start of the note',
  'go-end': 'Go to end of the note',
  'toggle-keyboard': 'Toggle keyboard',
  'configure-toolbar': 'Configure mobile toolbar',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
};

function name(key: string, values?: Record<string, string | number>): string {
  const text = strings[key] ?? key;
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (match, k: string) => (k in values ? String(values[k]) : match));
}

/** The highlight colours that have a command of their own. */
export const HIGHLIGHT_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;

/** A stored editor command: the public shape, the host's flags, and the predicate the mobile toolbar reads. */
export interface EditorCommand extends CommandInternal {
  /** Whether the toggle is "on" for the current selection; the mobile toolbar shows it as pressed. */
  editorIsActive?(editor: O.Editor): boolean;
}

type FullEditor = EditorInternal & Partial<EditorInternalOnDemand>;
type ClickableToken = { type: string; text: string; start: O.EditorPosition; end: O.EditorPosition };
type LinkTarget = false | 'tab' | 'split';

function full(editor: O.Editor): FullEditor {
  return asInternal(editor) as FullEditor;
}

function hotkey(key: string, ...modifiers: O.Modifier[]): O.Hotkey[] {
  return [{ modifiers, key }];
}

/** Whether the token at the caret, or at both ends of the selection, carries a class. */
function selectionHasToken(editor: O.Editor, token: string): boolean {
  const cm = full(editor).cm;
  if (!cm) return false;
  const tree = syntaxTree(cm.state);
  const probe = (pos: number, side: -1 | 1): boolean => {
    const classes = tree.resolveInner(pos, side).type.prop(tokenClassNodeProp);
    return !!classes && classes.split(' ').includes(token);
  };
  const { main } = cm.state.selection;
  if (main.empty) return probe(main.head, -1) || probe(main.head, 1);
  return probe(main.from, 1) && probe(main.to, -1);
}

const HEADING_LINE = /^(\s*#{1,6}[ \t]+)(.*?)[ \t]*$/;

export function registerEditorCommands(app: AppInternal): void {
  const add = (id: string, command: Omit<EditorCommand, 'id' | 'name'> & { name?: string }): void => {
    app.commands.addCommand({ ...command, id: `editor:${id}`, name: command.name ?? name(id) } as O.Command);
  };

  // --- Lazy targets -------------------------------------------------------------------------------

  const activeView = (): MarkdownViewInternal | null => {
    const workspace = anyPhase(app.workspace);
    return (workspace.getActiveViewOfType(MarkdownView as unknown as O.Constructor<O.MarkdownView>) as MarkdownViewInternal | null) ?? null;
  };
  const activeOwner = (): (MarkdownEditorOwner & O.MarkdownFileInfo) | null =>
    (anyPhase(app.workspace).activeEditor as (MarkdownEditorOwner & O.MarkdownFileInfo) | null) ?? null;
  const activeEditor = (): O.Editor | null => activeOwner()?.editor ?? null;

  const flip = (key: keyof EditorConfig) => (): void => {
    app.vault.setConfig(key, !getEditorConfig(app, key));
  };

  // --- Links ----------------------------------------------------------------------------------------

  const linkCommand = (target: LinkTarget) => (checking: boolean): boolean => {
    const owner = activeOwner();
    const editor = owner?.editor;
    if (!owner || !editor) return false;
    const getToken = (full(editor) as unknown as { getClickableTokenAt?(pos: O.EditorPosition): ClickableToken | null }).getClickableTokenAt;
    const token = getToken ? getToken.call(editor, editor.getCursor()) : null;
    if (!token || (token.type != 'internal-link' && token.type != 'external-link' && token.type != 'tag')) return false;
    if (checking) return true;
    if (token.type == 'internal-link') {
      void app.workspace.openLinkText(token.text, owner.file?.path ?? '', target);
    } else if (token.type == 'external-link') {
      const url = /^www\./i.test(token.text) ? `https://${token.text}` : token.text.includes('@') && !/^[a-z][a-z0-9+.-]*:/i.test(token.text) ? `mailto:${token.text}` : token.text;
      window.open(url, '_blank', 'noopener');
    } else {
      const search = app.internalPlugins?.getPluginById?.('global-search') as { instance?: { openGlobalSearch?(query: string): void } } | null | undefined;
      search?.instance?.openGlobalSearch?.(`tag:${token.text}`);
    }
    return true;
  };

  add('save-file', {
    icon: 'lucide-save',
    hotkeys: hotkey('S', 'Mod'),
    checkCallback: (checking) => {
      const view = activeView();
      if (!view || !view.file) return false;
      if (!checking) void view.save();
      return true;
    },
  });
  add('download-attachments', { icon: 'lucide-download', checkCallback: () => false });
  add('follow-link', { icon: 'lucide-link', hotkeys: hotkey('Enter', 'Alt'), checkCallback: linkCommand(false) });
  add('open-link-in-new-leaf', { icon: 'lucide-file-plus', hotkeys: hotkey('Enter', 'Mod'), checkCallback: linkCommand('tab') });
  add('open-link-in-new-split', { icon: 'lucide-separator-vertical', hotkeys: hotkey('Enter', 'Mod', 'Alt'), checkCallback: linkCommand('split') });

  // --- Focus ----------------------------------------------------------------------------------------

  for (const direction of ['top', 'bottom', 'left', 'right'] as const) {
    add(`focus-${direction}`, {
      icon: `lucide-arrow-${direction == 'top' ? 'up' : direction == 'bottom' ? 'down' : direction}`,
      checkCallback: (checking) => {
        const workspace = anyPhase(app.workspace) as unknown as {
          activeLeaf?: O.WorkspaceLeaf | null;
          getAdjacentLeafInDirection?(leaf: O.WorkspaceLeaf, direction: string): O.WorkspaceLeaf | null;
          setActiveLeaf(leaf: O.WorkspaceLeaf, params?: { focus?: boolean }): void;
        };
        const from = workspace.activeLeaf;
        if (!from || typeof workspace.getAdjacentLeafInDirection != 'function') return false;
        const leaf = workspace.getAdjacentLeafInDirection(from, direction);
        if (!leaf) return false;
        if (!checking) workspace.setActiveLeaf(leaf, { focus: true });
        return true;
      },
    });
  }

  add('rename-heading', {
    icon: 'lucide-heading',
    editorCheckCallback: (checking, editor) => {
      const line = editor.getCursor().line;
      const m = HEADING_LINE.exec(editor.getLine(line));
      if (!m) return false;
      if (!checking) editor.setSelection({ line, ch: m[1]!.length }, { line, ch: m[1]!.length + m[2]!.length });
      return true;
    },
  });

  add('toggle-readable-line-length', { icon: 'lucide-align-center', callback: flip('readableLineLength') });
  add('toggle-line-numbers', { icon: 'lucide-list-ordered', callback: flip('showLineNumber') });
  add('toggle-source', {
    icon: 'lucide-code-2',
    checkCallback: (checking) => {
      const view = activeView();
      if (!view || view.getMode() != 'source') return false;
      if (!checking) {
        const state = view.getState();
        void view.leaf.setViewState({ type: 'markdown', state: { ...state, source: !state.source } });
      }
      return true;
    },
  });

  const searchCommand = (replace: boolean) => (checking: boolean): boolean => {
    const target: { showSearch?(replace?: boolean): void } | null = activeOwner() ?? activeView();
    if (!target || typeof target.showSearch != 'function') return false;
    if (!checking) target.showSearch(replace);
    return true;
  };
  add('open-search', { icon: 'lucide-search', hotkeys: hotkey('F', 'Mod'), checkCallback: searchCommand(false) });
  add('open-search-replace', {
    icon: 'lucide-replace',
    // The one platform-dependent default: Cmd+Alt+F on macOS, Ctrl+H everywhere else.
    hotkeys: Platform.isMacOS ? hotkey('F', 'Mod', 'Alt') : hotkey('H', 'Mod'),
    checkCallback: searchCommand(true),
  });

  add('focus', {
    icon: 'lucide-text-cursor-input',
    checkCallback: (checking) => {
      const view = activeView();
      if (!view) return false;
      if (!checking) view.editor?.focus();
      return true;
    },
  });

  add('toggle-fold-properties', {
    icon: 'lucide-chevrons-down-up',
    checkCallback: (checking) => {
      const view = activeView();
      const metadata = view?.metadataEditor as { toggleCollapse?(): void } | null | undefined;
      if (!view || !view.canShowProperties() || !metadata || typeof metadata.toggleCollapse != 'function') return false;
      if (!checking) metadata.toggleCollapse();
      return true;
    },
  });

  // --- Folding --------------------------------------------------------------------------------------

  const execCheck = (command: O.EditorCommandName) => (checking: boolean, editor: O.Editor): boolean => {
    if (!checking) editor.exec(command);
    return true;
  };
  add('toggle-fold', { icon: 'lucide-chevron-right', allowProperties: true, editorCheckCallback: execCheck('toggleFold') });
  add('fold-all', { icon: 'lucide-chevrons-down-up', allowPreview: true, allowProperties: true, editorCheckCallback: execCheck('foldAll') });
  add('unfold-all', { icon: 'lucide-chevrons-up-down', allowPreview: true, allowProperties: true, editorCheckCallback: execCheck('unfoldAll') });
  add('fold-less', { icon: 'lucide-unfold-vertical', editorCallback: (editor) => full(editor).foldLess?.() });
  add('fold-more', { icon: 'lucide-fold-vertical', editorCallback: (editor) => full(editor).foldMore?.() });

  // --- Links, tags, headings ------------------------------------------------------------------------

  add('insert-wikilink', { icon: 'lucide-brackets', editorCallback: (editor) => full(editor).triggerWikilink?.(false) });
  add('insert-embed', { icon: 'lucide-sticky-note', editorCallback: (editor) => full(editor).triggerWikilink?.(true) });
  add('insert-link', { icon: 'lucide-link', hotkeys: hotkey('K', 'Mod'), editorCallback: (editor) => full(editor).insertMarkdownLink?.() });
  // Typed input, so that the tag suggester opens.
  add('insert-tag', { icon: 'lucide-tag', editorCallback: (editor) => editor.replaceSelection('#', 'input.type') });

  add('set-heading', {
    icon: 'lucide-heading',
    editorCallback: (editor) => {
      const e = full(editor);
      const level = e.getSelectionHeadingLevel?.() ?? 0;
      e.setHeading?.(level >= 6 ? 0 : level + 1);
    },
  });
  for (let level = 0; level <= 6; level++) {
    add(`set-heading-${level}`, {
      name: level == 0 ? name('set-heading-0') : name('set-heading-n', { level }),
      icon: level == 0 ? 'lucide-type' : `lucide-heading-${level}`,
      editorCallback: (editor) => full(editor).setHeading?.(level),
    });
  }

  // --- Inline formatting ------------------------------------------------------------------------------

  const format = (kind: string) => (editor: O.Editor): void => full(editor).toggleMarkdownFormatting?.(kind);
  add('toggle-bold', {
    icon: 'lucide-bold',
    hotkeys: hotkey('B', 'Mod'),
    editorCallback: format('bold'),
    editorIsActive: (editor) => selectionHasToken(editor, 'strong'),
  });
  add('toggle-italics', {
    icon: 'lucide-italic',
    hotkeys: hotkey('I', 'Mod'),
    editorCallback: format('italic'),
    editorIsActive: (editor) => selectionHasToken(editor, 'em'),
  });
  add('toggle-strikethrough', {
    icon: 'lucide-strikethrough',
    editorCallback: format('strikethrough'),
    editorIsActive: (editor) => selectionHasToken(editor, 'strikethrough'),
  });
  add('toggle-highlight', {
    icon: 'lucide-highlighter',
    editorCallback: (editor) => full(editor).toggleHighlight?.(),
    editorIsActive: (editor) => full(editor).isSelectionHighlighted?.() ?? selectionHasToken(editor, 'highlight'),
  });
  for (const color of HIGHLIGHT_COLORS) {
    add(`toggle-highlight-${color}`, {
      name: name('toggle-highlight-color', { color }),
      icon: 'lucide-highlighter',
      editorCallback: (editor) => full(editor).toggleHighlight?.(color),
    });
  }
  add('toggle-code', {
    icon: 'lucide-code-2',
    editorCallback: format('code'),
    editorIsActive: (editor) => selectionHasToken(editor, 'inline-code'),
  });
  add('toggle-inline-math', { icon: 'lucide-sigma', editorCallback: format('math') });
  add('toggle-blockquote', {
    icon: 'lucide-quote',
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).toggleBlockquote?.();
      return true;
    },
    editorIsActive: (editor) => full(editor).isSelectionBlockquote?.() ?? false,
  });
  add('toggle-comments', { icon: 'lucide-percent', hotkeys: hotkey('/', 'Mod'), editorCallback: (editor) => full(editor).toggleComment?.() });
  add('clear-formatting', {
    icon: 'lucide-eraser',
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).clearMarkdownFormatting?.();
      return true;
    },
  });

  // --- Lists ------------------------------------------------------------------------------------------

  add('toggle-bullet-list', {
    icon: 'lucide-list',
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).toggleBulletList?.();
      return true;
    },
    editorIsActive: (editor) => full(editor).isSelectionBulletList?.() ?? false,
  });
  add('toggle-numbered-list', {
    icon: 'lucide-list-ordered',
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).toggleNumberList?.();
      return true;
    },
    editorIsActive: (editor) => full(editor).isSelectionNumberList?.() ?? false,
  });
  add('toggle-checklist-status', {
    icon: 'lucide-check-square',
    // Registered with a lower-case key, as observed.
    hotkeys: hotkey('l', 'Mod'),
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).toggleCheckList?.();
      return true;
    },
    editorIsActive: (editor) => full(editor).isSelectionCheckedTask?.() ?? false,
  });
  add('cycle-list-checklist', {
    icon: 'lucide-list-checks',
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).toggleCheckList?.(true);
      return true;
    },
  });

  // --- Blocks -----------------------------------------------------------------------------------------

  add('insert-callout', {
    icon: 'lucide-quote',
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).insertCallout?.();
      return true;
    },
  });
  add('insert-codeblock', {
    icon: 'lucide-code-2',
    editorCheckCallback: (checking, editor) => {
      if (!checking) full(editor).insertCodeblock?.();
      return true;
    },
  });
  add('insert-horizontal-rule', { icon: 'lucide-minus', editorCallback: (editor) => full(editor).insertHorizontalRule?.() });
  add('insert-mathblock', { icon: 'lucide-sigma-square', editorCallback: (editor) => full(editor).insertMathBlock?.() });
  add('insert-table', { icon: 'lucide-table', editorCallback: (editor) => full(editor).insertTable?.() });
  add('insert-footnote', { icon: 'lucide-file-signature', editorCallback: (editor) => full(editor).insertFootnote?.() });

  add('indent-list', { icon: 'lucide-indent', editorCallback: (editor) => full(editor).indentList?.() });
  add('unindent-list', { icon: 'lucide-outdent', editorCallback: (editor) => full(editor).unindentList?.() });
  add('swap-line-up', { icon: 'lucide-corner-right-up', repeatable: true, editorCallback: (editor) => editor.exec('swapLineUp') });
  add('swap-line-down', { icon: 'lucide-corner-right-down', repeatable: true, editorCallback: (editor) => editor.exec('swapLineDown') });

  add('attach-file', {
    icon: 'lucide-paperclip',
    editorCallback: (editor) => {
      const input = activeDocument.body.createEl('input', { type: 'file', attr: { multiple: 'true', 'aria-hidden': 'true', tabindex: '-1' } });
      input.style.display = 'none';
      input.addEventListener('change', () => {
        const files = Array.from(input.files ?? []);
        input.remove();
        if (!files.length) return;
        const clipboard = (full(editor).editorComponent as unknown as { clipboardManager?: { insertFiles?(files: File[]): unknown } } | undefined)?.clipboardManager;
        void clipboard?.insertFiles?.(files);
      });
      // A dismissed picker fires `cancel` where the browser supports it; otherwise the input is
      // cleaned up the next time the command runs.
      input.addEventListener('cancel', () => input.remove());
      for (const stale of Array.from(activeDocument.body.querySelectorAll('input[data-editor-attach]'))) if (stale !== input) stale.remove();
      input.dataset.editorAttach = '';
      input.click();
    },
  });

  add('delete-paragraph', { icon: 'lucide-trash-2', hotkeys: hotkey('D', 'Mod'), repeatable: true, editorCallback: (editor) => editor.exec('deleteLine') });

  add('add-cursor-below', {
    icon: 'lucide-arrow-down-to-line',
    repeatable: true,
    editorCheckCallback: (checking, editor) => {
      const cm = full(editor).cm;
      if (!cm) return false;
      if (!checking) addCursorBelow(cm);
      return true;
    },
  });
  add('add-cursor-above', {
    icon: 'lucide-arrow-up-to-line',
    repeatable: true,
    editorCheckCallback: (checking, editor) => {
      const cm = full(editor).cm;
      if (!cm) return false;
      if (!checking) addCursorAbove(cm);
      return true;
    },
  });

  add('toggle-spellcheck', { icon: 'lucide-spell-check', callback: flip('spellcheck') });

  // --- Tables: available only inside a table cell editor, which does not exist yet -----------------------

  const tableIds = [
    'row-before', 'row-after', 'row-up', 'row-down', 'row-copy', 'row-delete',
    'col-before', 'col-after', 'col-left', 'col-right', 'col-copy', 'col-delete',
    'col-align-left', 'col-align-center', 'col-align-right',
  ];
  for (const id of tableIds) {
    add(`table-${id}`, {
      icon: 'lucide-table',
      editorCheckCallback: (_checking, editor) => !!(editor as unknown as { inTableCell?: boolean }).inTableCell,
    });
  }

  add('context-menu', {
    icon: 'lucide-menu',
    editorCallback: (editor) => {
      const cm = full(editor).cm;
      if (!cm) return;
      const rect = cm.coordsAtPos(cm.state.selection.main.head);
      const box = cm.contentDOM.getBoundingClientRect();
      const clientX = rect ? rect.left : box.left, clientY = rect ? rect.bottom : box.top;
      cm.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY, button: 2 }));
    },
  });

  // --- Mobile-only (the default mobile toolbar and mobile plugins refer to them) ----------------------------

  add('undo', { icon: 'lucide-undo-2', mobileOnly: true, editorCallback: (editor) => editor.undo() });
  add('redo', { icon: 'lucide-redo-2', mobileOnly: true, editorCallback: (editor) => editor.redo() });
  const carets: Array<[string, O.EditorCommandName, string]> = [
    ['move-caret-up', 'goUp', 'lucide-arrow-up'],
    ['move-caret-down', 'goDown', 'lucide-arrow-down'],
    ['move-caret-left', 'goLeft', 'lucide-arrow-left'],
    ['move-caret-right', 'goRight', 'lucide-arrow-right'],
    ['go-start', 'goStart', 'lucide-arrow-up-to-line'],
    ['go-end', 'goEnd', 'lucide-arrow-down-to-line'],
  ];
  for (const [id, command, icon] of carets) add(id, { icon, mobileOnly: true, repeatable: true, editorCallback: (editor) => editor.exec(command) });

  add('toggle-keyboard', {
    icon: 'lucide-keyboard',
    mobileOnly: true,
    checkCallback: (checking) => {
      const editor = activeEditor();
      if (!editor) return false;
      if (!checking) {
        if (editor.hasFocus()) editor.blur();
        else editor.focus();
      }
      return true;
    },
  });
  add('configure-toolbar', {
    icon: 'lucide-settings-2',
    mobileOnly: true,
    callback: () => {
      const setting = app.setting as unknown as { open?(): void; openTabById?(id: string): void } | undefined;
      try {
        setting?.open?.();
        setting?.openTabById?.('mobile');
      } catch (error) {
        console.error(error);
      }
    },
  });
  add('cut', { icon: 'lucide-scissors', mobileOnly: true, editorCallback: () => void activeDocument.execCommand('cut') });
  add('copy', { icon: 'lucide-copy', mobileOnly: true, editorCallback: () => void activeDocument.execCommand('copy') });
  add('paste', {
    icon: 'lucide-clipboard-paste',
    mobileOnly: true,
    editorCallback: (editor) => {
      void (async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (text) editor.replaceSelection(text, 'input.paste');
        } catch (error) {
          // No clipboard permission: the browser's own paste gesture still works.
          console.warn(error);
        }
      })();
    },
  });
}
