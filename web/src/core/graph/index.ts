// The graph core plugin: the global graph view and the local graph of the active note
// (`graph.json`: design/compat/vault-format.md §1.7).
import { debounce, Keymap, Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import type * as O from 'obsidian';
import { normalizeOptions, type GraphOptions } from './options';
import { t } from './strings';
import { GRAPH_VIEW_TYPE, GraphView, LOCAL_GRAPH_VIEW_TYPE, LocalGraphView, type GraphHost } from './view';

const ICON = 'lucide-git-fork';

export class GraphPlugin extends Plugin implements GraphHost {
  declare options: GraphOptions;
  hadStoredScale = false;
  /** The options file does not exist yet; it is written when the graph is first opened. */
  private unsaved = false;
  requestSaveOptions = debounce(() => void this.saveData(this.options), 500, true);

  async onload(): Promise<void> {
    this.adoptRawOptions();
    // The casts bridge our view classes to the typings' nominal `View` (it has protected members).
    this.registerView(GRAPH_VIEW_TYPE, (leaf) => new GraphView(leaf, this) as unknown as O.View);
    this.registerView(LOCAL_GRAPH_VIEW_TYPE, (leaf) => new LocalGraphView(leaf, this) as unknown as O.View);
    this.addCommand({ id: 'open', name: t('command.open'), icon: ICON, callback: () => void this.openGraph() });
    this.addCommand({
      id: 'open-local',
      name: t('command.openLocal'),
      icon: ICON,
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== 'md') return false;
        if (!checking) void this.openLocalGraph();
        return true;
      },
    });
    this.addRibbonIcon(ICON, t('command.open'), (evt) => void this.openGraph(Keymap.isModEvent(evt)));
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file, source) => {
        if (source !== 'more-options' && source !== 'tab-header') return;
        if ((file as O.TFile).extension !== 'md') return;
        menu.addItem((item) => item.setSection('view.linked').setTitle(t('command.openLocal')).setIcon(ICON).onClick(() => void this.openLocalGraph()));
      }),
    );
  }

  onunload(): void {
    this.requestSaveOptions.run();
  }

  /** `graph.json` changed on another device: every open graph follows. */
  onExternalSettingsChange(): void {
    this.adoptRawOptions();
    for (const leaf of this.app.workspace.getLeavesOfType(GRAPH_VIEW_TYPE)) {
      const view = leaf.view as unknown;
      if (view instanceof GraphView) view.adoptOptions(this.options);
    }
  }

  /** The manager hands over the parsed file; the views work on a complete, valid set of options. */
  private adoptRawOptions(): void {
    const raw = this.options as unknown as Record<string, unknown>;
    this.hadStoredScale = Object.prototype.hasOwnProperty.call(raw, 'scale');
    this.unsaved = Object.keys(raw).length === 0;
    this.options = normalizeOptions(raw);
  }

  /** Shows the global graph: the tab that already holds it, or a tab of its own. */
  async openGraph(newLeaf: O.PaneType | boolean = false): Promise<void> {
    const workspace = this.app.workspace;
    const existing = workspace.getLeavesOfType(GRAPH_VIEW_TYPE)[0];
    if (existing && !newLeaf) {
      await workspace.revealLeaf(existing);
    } else {
      // A note that is being read is not replaced by the graph: the graph gets a tab of its own.
      const leaf = workspace.getLeaf(newLeaf || workspace.getActiveFile() !== null ? 'tab' : false);
      await leaf.setViewState({ type: GRAPH_VIEW_TYPE, active: true });
      await workspace.revealLeaf(leaf);
    }
    if (this.unsaved) {
      this.unsaved = false;
      this.requestSaveOptions();
    }
  }

  /** Shows the local graph of the active note in the right sidebar. */
  async openLocalGraph(): Promise<void> {
    const workspace = this.app.workspace;
    const file = workspace.getActiveFile();
    const leaf = await workspace.ensureSideLeaf(LOCAL_GRAPH_VIEW_TYPE, 'right', { active: true, reveal: true, state: file ? { file: file.path } : undefined });
    await workspace.revealLeaf(leaf);
  }
}

const definition: InternalPluginDefinition = {
  id: 'graph',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app, manifest) => new GraphPlugin(app, manifest),
};
export default definition;
