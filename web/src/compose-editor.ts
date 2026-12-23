// The editor owner's parts of the composition. TEMPORARY stand-ins until the editor branch is
// merged: the app starts and shows notes in the reading view, but there is no editing.
import type * as I from './obsidian/internal';

class EditorSuggestManagerStandIn {
  suggests: unknown[] = [];
  currentSuggest: unknown = null;
  constructor(readonly app: unknown) {}
  addSuggest(suggest: unknown): void {
    this.suggests.push(suggest);
  }
  removeSuggest(suggest: unknown): void {
    const index = this.suggests.indexOf(suggest);
    if (index !== -1) this.suggests.splice(index, 1);
  }
  close(): void {}
  trigger(): void {}
}

class FoldManagerStandIn {
  constructor(readonly app: unknown) {}
  load(): unknown {
    return null;
  }
  save(): void {}
  async savePath(): Promise<void> {}
  async loadPath(): Promise<unknown> {
    return null;
  }
}

class MobileToolbarStandIn {
  containerEl = document.createElement('div');
  constructor(readonly app: unknown) {}
  update(): void {}
  show(): void {}
  hide(): void {}
}

export const editorParts = {
  EditorSuggestManager: EditorSuggestManagerStandIn as unknown as I.AppConstructors['EditorSuggestManager'],
  FoldManager: FoldManagerStandIn as unknown as I.AppConstructors['FoldManager'],
  MobileToolbar: MobileToolbarStandIn as unknown as I.AppConstructors['MobileToolbar'],
  registerBuiltins: undefined as I.BuiltinRegistrar | undefined,
  prepareHost(_win: Window): void {},
};
