import type { App, Command, PluginManifest } from 'obsidian';
import { FuzzySuggestModal, Plugin, PluginSettingTab, Setting } from '@obsidian';
import { asInternal, type InternalPluginDefinition } from '@obsidian/internal';
import { CommandPaletteModal } from './modal';
import { pushRecent, rankCommands } from './rank';
import { t } from './strings';

interface PaletteOptions {
  pinned?: string[];
}

const RECENT_KEY = 'command-palette-recent';
const RECENT_MAX = 12;

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

export class CommandPalettePlugin extends Plugin {
  /** The parsed `command-palette.json`; the manager assigns it before `onload`. */
  declare options: PaletteOptions;
  /** Command ids, most recently run first. Per device: what one runs on a phone differs from a desk. */
  private recent: string[] = [];

  async onload(): Promise<void> {
    this.recent = stringList(this.app.loadLocalStorage(RECENT_KEY));
    this.addCommand({
      id: 'open',
      name: t('commandOpen'),
      icon: 'lucide-terminal',
      hotkeys: [{ modifiers: ['Mod'], key: 'p' }],
      callback: () => this.open(),
    });
    this.addRibbonIcon('lucide-terminal', t('commandOpen'), () => this.open());
    this.addSettingTab(new CommandPaletteSettingTab(this.app, this));
  }

  get pinned(): string[] {
    return stringList(this.options?.pinned);
  }

  async setPinned(pinned: string[]): Promise<void> {
    this.options = { ...(this.options ?? {}), pinned };
    await this.saveData(this.options);
  }

  /**
   * The commands the palette offers right now, pinned ones first. Observed on the reference
   * instance by name only (plugin-loader §6.4).
   */
  getCommands(): Command[] {
    return rankCommands('', this.available(), this.pinned, this.recent, Infinity).map((entry) => entry.command);
  }

  /**
   * Commands that pass their check for the current context. Called before the palette takes the
   * focus: editor commands look at what is focused.
   */
  private available(): Command[] {
    const own = `${this.manifest.id}:open`;
    return asInternal(this.app)
      .commands.listCommands()
      .filter((command) => command.id !== own && typeof command.name === 'string');
  }

  /** Synchronous: the field must get the focus inside the tap, or a phone keeps its keyboard down. */
  open(): void {
    const commands = this.available();
    const modal = new CommandPaletteModal(
      this.app,
      {
        pinned: () => this.pinned,
        recent: () => this.recent,
        run: (command, evt) => this.run(command, evt),
      },
      commands,
    );
    modal.open();
  }

  private run(command: Command, evt: MouseEvent | KeyboardEvent): void {
    this.recent = pushRecent(this.recent, command.id, RECENT_MAX);
    this.app.saveLocalStorage(RECENT_KEY, this.recent);
    asInternal(this.app).commands.executeCommandById(command.id, evt);
  }
}

class PinCommandModal extends FuzzySuggestModal<Command> {
  private readonly items: Command[];
  private readonly choose: (command: Command) => void;

  constructor(app: App, items: Command[], choose: (command: Command) => void) {
    super(app);
    this.items = items;
    this.choose = choose;
    this.setPlaceholder(t('settingSelectPlaceholder'));
    // The same sheet, with the same way out, as the palette itself on a phone.
    this.containerEl.addClasses(['mod-command-palette', 'mod-find-prompt']);
    this.modalEl.addClasses(['mod-command-palette', 'mod-find-prompt']);
    this.inputEl.setAttribute('aria-label', t('settingSelectPlaceholder'));
    const cancelEl = this.ctaEl.createEl('button', { cls: 'prompt-cancel-button', text: t('cancel'), attr: { type: 'button' } });
    cancelEl.addEventListener('click', () => this.close());
  }

  getItems(): Command[] {
    return this.items;
  }

  getItemText(command: Command): string {
    return command.name;
  }

  onChooseItem(command: Command): void {
    this.choose(command);
  }
}

class CommandPaletteSettingTab extends PluginSettingTab {
  declare plugin: CommandPalettePlugin;

  constructor(app: App, plugin: CommandPalettePlugin) {
    super(app, plugin);
    this.icon = 'lucide-terminal';
  }

  display(): void {
    const { containerEl, plugin } = this;
    const commands = asInternal(this.app).commands;
    const pinned = plugin.pinned;
    containerEl.empty();

    new Setting(containerEl)
      .setName(t('settingNew'))
      .setDesc(t('settingNewDesc'))
      .addButton((button) =>
        button.setButtonText(t('settingSelect')).onClick(() => {
          const candidates = Object.values(commands.commands)
            .filter((command) => !pinned.includes(command.id) && typeof command.name === 'string')
            .sort((a, b) => a.name.localeCompare(b.name));
          new PinCommandModal(this.app, candidates, (command) => void this.savePinned([...plugin.pinned, command.id])).open();
        }),
      );

    new Setting(containerEl).setName(t('settingPinnedHeading')).setHeading();
    if (pinned.length === 0) {
      containerEl.createDiv({ cls: 'setting-item-description command-palette-pinned-empty', text: t('settingPinnedEmpty') });
      return;
    }
    pinned.forEach((id, index) => {
      const command = commands.findCommand(id);
      const setting = new Setting(containerEl).setName(command?.name ?? id).setClass('command-palette-pinned-item');
      if (!command) setting.setDesc(t('settingUnavailable'));
      setting.addExtraButton((button) =>
        button
          .setIcon('lucide-arrow-up')
          .setTooltip(t('settingMoveUp'))
          .setDisabled(index === 0)
          .onClick(() => void this.savePinned(move(pinned, index, index - 1))),
      );
      setting.addExtraButton((button) =>
        button
          .setIcon('lucide-arrow-down')
          .setTooltip(t('settingMoveDown'))
          .setDisabled(index === pinned.length - 1)
          .onClick(() => void this.savePinned(move(pinned, index, index + 1))),
      );
      setting.addExtraButton((button) =>
        button
          .setIcon('lucide-x')
          .setTooltip(t('settingUnpin'))
          .onClick(() => void this.savePinned(pinned.filter((other) => other !== id))),
      );
    });
  }

  private async savePinned(pinned: string[]): Promise<void> {
    await this.plugin.setPinned(pinned);
    this.display();
  }
}

function move(list: readonly string[], from: number, to: number): string[] {
  const out = list.slice();
  const [entry] = out.splice(from, 1);
  if (entry !== undefined) out.splice(to, 0, entry);
  return out;
}

const definition: InternalPluginDefinition = {
  id: 'command-palette',
  name: t('name'),
  description: t('description'),
  defaultOn: true,
  create: (app: App, manifest: PluginManifest) => new CommandPalettePlugin(app, manifest),
};

export default definition;
