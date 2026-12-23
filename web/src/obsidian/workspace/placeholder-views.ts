// Stand-ins for views that are not there: a leaf that has not been shown since the layout loaded
// (deferred), and a leaf whose view type nobody has registered (unknown). Both report the saved type
// and hand the saved state back unchanged, so `getLeavesOfType` and the layout file stay right
// (plugin-loader §4.4, vault-format §1.6).
import type * as O from 'obsidian';
import { t } from './strings';
import { ItemView, View } from './views';

/** A view state as it is stored in the layout file: with the icon and title the tab was last shown with. */
export interface SavedViewState extends O.ViewState {
  icon?: string;
  title?: string;
}

export class DeferredView extends View {
  viewState: SavedViewState;
  eState: unknown;

  constructor(leaf: O.WorkspaceLeaf, viewState: SavedViewState, eState?: unknown) {
    super(leaf);
    this.viewState = viewState;
    this.eState = eState;
    this.navigation = true;
  }

  getViewType(): string {
    // Undefined while the base constructor runs; the content element keeps `data-type="undefined"` (DC §3.4).
    return this.viewState?.type;
  }

  getDisplayText(): string {
    return this.viewState.title ?? '';
  }

  getIcon(): O.IconName {
    return this.viewState.icon || 'lucide-file';
  }

  getState(): Record<string, unknown> {
    return this.viewState.state ?? {};
  }

  getEphemeralState(): Record<string, unknown> {
    return (this.eState as Record<string, unknown>) ?? {};
  }
}

export class UnknownView extends ItemView {
  viewType: string;
  state: Record<string, unknown>;
  savedTitle: string;
  savedIcon: string;

  constructor(leaf: O.WorkspaceLeaf, viewState: SavedViewState) {
    super(leaf);
    this.viewType = viewState.type;
    this.state = viewState.state ?? {};
    this.savedTitle = viewState.title ?? '';
    this.savedIcon = viewState.icon ?? '';
    this.containerEl.setAttribute('data-type', this.viewType);
    const emptyEl = this.contentEl.createDiv('empty-state').createDiv('empty-state-container');
    emptyEl.createDiv({ cls: 'empty-state-title', text: t('unknown.title') });
    emptyEl.createDiv({ cls: 'empty-state-message', text: t('unknown.message', { type: this.viewType }) });
  }

  getViewType(): string {
    return this.viewType;
  }

  getDisplayText(): string {
    return this.savedTitle || this.viewType;
  }

  getIcon(): O.IconName {
    return this.savedIcon || 'lucide-ghost';
  }

  getState(): Record<string, unknown> {
    return this.state;
  }

  async setState(state: unknown, _result: O.ViewStateResult): Promise<void> {
    if (state && typeof state === 'object') this.state = state as Record<string, unknown>;
  }
}
