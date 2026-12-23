// Level 2 of the edit component chain (design/compat/editor.md §3.6): the Markdown editor. Adds the
// language, the list keys, the fold / indent-guide / line-number dynamics, `setCssClass`, and the
// update handler that fires the workspace's `editor-change` and `editor-selection-change`.
// Plugins subclass this class (Kanban takes it two prototype steps up from an embed's edit mode),
// so the constructor is exactly `(app, containerEl, owner)` and `buildLocalExtensions`,
// `getDynamicExtensions` and `onUpdate` are called virtually.
import { foldEffect, foldable, foldedRanges, unfoldEffect } from '@codemirror/language';
import { Compartment, type Extension, type StateEffect } from '@codemirror/state';
import { keymap, type ViewUpdate } from '@codemirror/view';
import type * as O from 'obsidian';
import { anyPhase } from '../../internal';
import { folding } from '../extensions/folding';
import { hangingIndent } from '../extensions/hanging-indent';
import { markdownLanguage, onLanguageReset, type LanguageVariant } from '../extensions/language';
import { indentGuides, lineNumberGutter, smartIndentList } from '../extensions/misc';
import type { FoldInfo, MarkdownEditorOwner } from '../internal';
import { BaseEditor } from './base-editor';

const MARKDOWN_CONFIG_KEYS = new Set(['showLineNumber', 'showIndentGuide', 'foldHeading', 'foldIndent', 'propertiesInDocument']);
const LIST_LINE_RE = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s/;

export class MarkdownEditor extends BaseEditor {
  /** Holds the language, so it can be swapped when a legacy highlighting mode arrives. */
  protected languageCompartment = new Compartment();

  constructor(app: O.App, containerEl: HTMLElement, owner: MarkdownEditorOwner) {
    super(app, containerEl, owner);
    this.cleanupFns.push(onLanguageReset(() => this.resetSyntaxHighlighting()));
  }

  /** Which language variant this editor uses. */
  protected languageVariant(): LanguageVariant {
    return this.parseFrontmatter ? 'full' : 'no-frontmatter';
  }

  buildLocalExtensions(): Extension[] {
    const extensions = super.buildLocalExtensions();
    extensions.push(
      this.languageCompartment.of(markdownLanguage(this.languageVariant())),
      hangingIndent,
      keymap.of([
        {
          key: 'Enter',
          run: (view) => {
            // Only with smart lists on; otherwise the base keymap inserts the line break.
            if (!view.state.facet(smartIndentList)) return false;
            this.editor.newlineAndIndentContinueMarkdownList();
            return true;
          },
          shift: (view) => {
            if (!view.state.facet(smartIndentList)) return false;
            this.editor.newlineAndIndentOnly();
            return true;
          },
        },
        {
          key: 'Tab',
          run: () => {
            this.indentOrInsertTab();
            return true;
          },
          shift: () => {
            this.editor.unindentList();
            return true;
          },
        },
      ]),
    );
    return extensions;
  }

  /**
   * Tab: list items and multi-line selections are indented at the line start; a caret in ordinary
   * text gets one indent unit at the caret.
   */
  protected indentOrInsertTab(): void {
    const { state } = this.cm;
    const plainCarets = state.selection.ranges.every((range) => range.empty && !LIST_LINE_RE.test(state.doc.lineAt(range.head).text));
    if (plainCarets && !state.readOnly) {
      const unit = this.config('useTab') ? '\t' : '    ';
      this.cm.dispatch(state.replaceSelection(unit), { userEvent: 'input.indent', scrollIntoView: true });
      return;
    }
    this.editor.indentList();
  }

  getDynamicExtensions(): Extension[] {
    const extensions = super.getDynamicExtensions();
    const foldHeading = !!this.config('foldHeading'), foldIndent = !!this.config('foldIndent');
    if (this.config('showLineNumber')) extensions.push(lineNumberGutter());
    if (this.config('showIndentGuide')) extensions.push(indentGuides);
    extensions.push(folding({ heading: foldHeading, indent: foldIndent, frontmatter: this.parseFrontmatter && (foldHeading || foldIndent) }));
    return extensions;
  }

  protected updateClasses(): void {
    super.updateClasses();
    this.editorEl.toggleClass('is-folding', !!this.config('foldHeading') || !!this.config('foldIndent'));
  }

  onConfigChanged(key: string): void {
    if (MARKDOWN_CONFIG_KEYS.has(key)) this.updateOptions();
    else super.onConfigChanged(key);
  }

  /** Applies the note's `cssclasses`. */
  setCssClass(classes: string[]): void {
    for (const cls of this.cssClasses) if (cls) this.editorEl.removeClass(cls);
    this.cssClasses = classes.filter((cls) => typeof cls == 'string' && cls.trim() != '' && !/\s/.test(cls));
    for (const cls of this.cssClasses) this.editorEl.addClass(cls);
  }

  onUpdate(update: ViewUpdate, changed: boolean): void {
    super.onUpdate(update, changed);
    const workspace = anyPhase(this.app.workspace) as unknown as { trigger?(name: string, ...args: unknown[]): void } | undefined;
    let userChange = false, foldChange = false;
    for (const tr of update.transactions) {
      if (tr.docChanged && !tr.isUserEvent('set')) userChange = true;
      for (const effect of tr.effects) if (effect.is(foldEffect) || effect.is(unfoldEffect)) foldChange = true;
    }
    if (changed) workspace?.trigger?.('editor-change', this.editor, this.owner);
    if (update.selectionSet || userChange || update.focusChanged) workspace?.trigger?.('editor-selection-change', this.editor, this.owner);
    if (userChange) this.requestOnInternalDataChange();
    if (foldChange) this.requestSaveFolds();
  }

  // --- Folds --------------------------------------------------------------------------------------

  /** `{folds: [{from, to}], lines}` in 0-based lines; `null` before the first document. */
  getFoldInfo(): FoldInfo | null {
    if (!this.cmInit) return null;
    const { state } = this.cm;
    const folds: FoldInfo['folds'] = [];
    foldedRanges(state).between(0, state.doc.length, (from, to) => {
      folds.push({ from: state.doc.lineAt(from).number - 1, to: state.doc.lineAt(to).number - 1 });
    });
    return { folds, lines: state.doc.lines };
  }

  /** Applied only when the line count still matches: unfolds everything, then folds each entry again. */
  applyFoldInfo(info: FoldInfo): void {
    if (!this.cmInit || !info || !Array.isArray(info.folds)) return;
    const { state } = this.cm;
    if (info.lines !== state.doc.lines) return;
    const effects: StateEffect<unknown>[] = [];
    foldedRanges(state).between(0, state.doc.length, (from, to) => void effects.push(unfoldEffect.of({ from, to })));
    for (const fold of info.folds) {
      if (fold.from < 0 || fold.from >= state.doc.lines) continue;
      const line = state.doc.line(fold.from + 1);
      const range = foldable(state, line.from, line.to);
      if (!range) continue;
      const end = fold.to >= 0 && fold.to < state.doc.lines ? state.doc.line(fold.to + 1).to : range.to;
      effects.push(foldEffect.of({ from: range.from, to: Math.max(range.to, end) }));
    }
    if (effects.length) this.cm.dispatch({ effects });
  }

  /** Re-highlights with fresh language objects (a legacy language mode has just been loaded). */
  resetSyntaxHighlighting(): void {
    if (!this.cmInit || this.destroyed) return;
    this.cm.dispatch({ effects: this.languageCompartment.reconfigure(markdownLanguage(this.languageVariant())) });
  }
}

