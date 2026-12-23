import type * as O from 'obsidian';
import { MarkdownView, Plugin, PluginSettingTab, Setting } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { InDocumentBacklinks } from './in-document';
import { registerPane, revealPane } from './kit/pane';
import { STRINGS } from './strings';
import { BACKLINK_HOVER_SOURCE, BACKLINK_VIEW_TYPE, BacklinkView } from './view';

interface BacklinkOptions {
  backlinkInDocument?: boolean;
}

class BacklinkPlugin extends Plugin {
  declare options: BacklinkOptions;
  private inDocument: InDocumentBacklinks | null = null;

  async onload(): Promise<void> {
    registerPane(this, BACKLINK_VIEW_TYPE, 'right', (leaf) => new BacklinkView(leaf));
    this.registerHoverLinkSource(BACKLINK_HOVER_SOURCE, { display: STRINGS.hoverSource, defaultMod: true });
    this.inDocument = this.addChild(new InDocumentBacklinks(this.app, () => this.options?.backlinkInDocument === true));

    this.addCommand({ id: 'open', name: STRINGS.commandOpen, icon: 'links-coming-in', callback: () => void revealPane(this.app, BACKLINK_VIEW_TYPE, 'right') });
    this.addCommand({
      id: 'open-backlinks',
      name: STRINGS.commandOpenForNote,
      icon: 'links-coming-in',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) void this.openFor(file);
        return true;
      },
    });
    this.addCommand({
      id: 'toggle-backlinks-in-document',
      name: STRINGS.commandToggleInDocument,
      icon: 'links-coming-in',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView as unknown as O.Constructor<O.MarkdownView>) as unknown as MarkdownView | null;
        if (!view) return false;
        if (!checking) this.inDocument?.toggle(view);
        return true;
      },
    });
    this.addSettingTab(new BacklinkSettingTab(this.app, this));
  }

  onExternalSettingsChange(): void {
    this.inDocument?.sync();
  }

  async setInDocument(value: boolean): Promise<void> {
    this.options = { ...this.options, backlinkInDocument: value };
    await this.saveData(this.options);
    this.inDocument?.sync();
  }

  /** A second backlinks tab that stays on one note. */
  private async openFor(file: O.TFile): Promise<void> {
    const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf('tab');
    await leaf.setViewState({ type: BACKLINK_VIEW_TYPE, state: { file: file.path }, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }
}

class BacklinkSettingTab extends PluginSettingTab {
  constructor(
    app: O.App,
    private owner: BacklinkPlugin,
  ) {
    super(app, owner);
  }

  display(): void {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName(STRINGS.settingInDocumentName)
      .setDesc(STRINGS.settingInDocumentDesc)
      .addToggle((toggle) => toggle.setValue(this.owner.options?.backlinkInDocument === true).onChange((value) => void this.owner.setInDocument(value)));
  }
}

const definition: InternalPluginDefinition = {
  id: 'backlink',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: true,
  create: (app, manifest) => new BacklinkPlugin(app, manifest),
};
export default definition;
