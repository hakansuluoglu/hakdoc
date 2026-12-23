// `app.workspace.editorSuggest` (design/compat/editor.md §4.3): the workspace-wide list of editor
// suggests. Every editor's update listener calls `trigger` 50 ms after an update; the first suggest
// that claims the cursor position wins. Plugins read and change `suggests` directly.
import type * as O from 'obsidian';
import { asInternal, type AppInternal } from '../internal';
import type { EditorSuggestInternal, EditorSuggestManager as EditorSuggestManagerContract } from './internal';
import { CalloutSuggest } from './suggests/callout-suggest';
import { LinkSuggest } from './suggests/link-suggest';
import { SubpathSuggest } from './suggests/subpath-suggest';
import { TagSuggest } from './suggests/tag-suggest';

/* eslint-disable @typescript-eslint/no-explicit-any */
export class EditorSuggestManager implements EditorSuggestManagerContract {
  app: AppInternal;
  suggests: Array<O.EditorSuggest<any>>;
  currentSuggest: O.EditorSuggest<any> | null;

  constructor(app: AppInternal) {
    this.app = app;
    this.suggests = [];
    this.currentSuggest = null;
    // The four built-ins come first; they read `app.*` only when triggered, because the workspace
    // and the metadata cache do not exist yet when this constructor runs.
    this.addSuggest(new LinkSuggest(app));
    this.addSuggest(new SubpathSuggest(app));
    this.addSuggest(new TagSuggest(app));
    this.addSuggest(new CalloutSuggest(app));
  }

  addSuggest(suggest: O.EditorSuggest<any>): void {
    this.suggests.push(suggest);
  }

  removeSuggest(suggest: O.EditorSuggest<any>): void {
    if (this.currentSuggest === suggest) this.close();
    const index = this.suggests.indexOf(suggest);
    if (index > -1) this.suggests.splice(index, 1);
  }

  trigger(editor: O.Editor, file: O.TFile | null, typed: boolean): void {
    const cm = asInternal(editor).cm;
    const focused = cm ? cm.hasFocus : editor.hasFocus();
    if (!focused) return;
    // A copy: a suggest may add or remove suggests while it is asked.
    for (const suggest of this.suggests.slice()) {
      const trigger = (suggest as unknown as EditorSuggestInternal<any>).trigger;
      if (typeof trigger != 'function') continue;
      let claimed: boolean | undefined;
      try {
        claimed = trigger.call(suggest, editor, file, typed);
      } catch (error) {
        // One plugin's suggest must not silence the ones after it.
        console.error(error);
        continue;
      }
      if (!claimed) continue;
      if (this.currentSuggest !== suggest) {
        // Also without typing: the open popup of a suggest that no longer claims the position has
        // lost its context and must not stay selectable.
        this.close();
        if (typed) this.currentSuggest = suggest;
      }
      return;
    }
    this.close();
  }

  /** Closes the open popup, if any. Editors call it on blur, when hidden and when destroyed. */
  close(): void {
    const current = this.currentSuggest;
    this.currentSuggest = null;
    if (!current) return;
    try {
      current.close();
    } catch (error) {
      console.error(error);
    }
  }
}
