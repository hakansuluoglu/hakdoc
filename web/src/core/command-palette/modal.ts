import type { App, Command, Instruction } from 'obsidian';
import { SuggestModal, renderMatches, setIcon } from '@obsidian';
import { asInternal } from '@obsidian/internal';
import { prefixLength, rankCommands, type RankedCommand } from './rank';
import { t } from './strings';

/** Every command fits: a user also scrolls this list to see what there is. */
const MAX_ROWS = 1000;

export interface PaletteHost {
  /** Command ids, in pin order. */
  pinned(): string[];
  /** Command ids, most recently run first. */
  recent(): string[];
  run(command: Command, evt: MouseEvent | KeyboardEvent): void;
}

export class CommandPaletteModal extends SuggestModal<RankedCommand<Command>> {
  private readonly host: PaletteHost;
  private readonly commands: Command[];

  constructor(app: App, host: PaletteHost, commands: Command[]) {
    super(app);
    this.host = host;
    this.commands = commands;
    this.limit = 0;
    this.emptyStateText = t('empty');

    // `mod-find-prompt`: the phone sheet of styles/core/find-prompt.css.
    this.containerEl.addClasses(['mod-command-palette', 'mod-find-prompt']);
    this.modalEl.addClasses(['mod-command-palette', 'mod-find-prompt']);
    this.modalEl.setAttribute('aria-label', t('name'));
    this.inputEl.setAttribute('aria-label', t('inputLabel'));
    this.inputEl.setAttribute('aria-autocomplete', 'list');
    // What is typed decides its own direction.
    this.inputEl.setAttribute('dir', 'auto');
    this.inputEl.setAttribute('enterkeyhint', 'go');
    this.clearButtonEl.setAttribute('aria-label', t('clear'));
    this.setPlaceholder(t('placeholder'));
    const instructions: Instruction[] = [
      { command: '↑↓', purpose: t('instructNavigate') },
      { command: '↵', purpose: t('instructRun') },
      { command: 'esc', purpose: t('instructDismiss') },
    ];
    this.setInstructions(instructions);
    // Shown on the phone profile only (styles/core/find-prompt.css).
    const cancelEl = this.ctaEl.createEl('button', { cls: 'prompt-cancel-button', text: t('cancel'), attr: { type: 'button' } });
    cancelEl.addEventListener('click', () => this.close());
  }

  getSuggestions(query: string): RankedCommand<Command>[] {
    return rankCommands(query, this.commands, this.host.pinned(), this.host.recent(), MAX_ROWS);
  }

  renderSuggestion(item: RankedCommand<Command>, el: HTMLElement): void {
    const { command, matches } = item;
    el.addClass('mod-complex');
    const titleEl = el.createDiv('suggestion-content').createDiv({ cls: 'suggestion-title', attr: { dir: 'auto' } });
    const prefix = prefixLength(command.name);
    if (prefix > 0) {
      // The prefix keeps its colon; the gap after it is the span's margin.
      renderMatches(titleEl.createSpan('suggestion-prefix'), command.name.slice(0, prefix - 1), matches);
    }
    renderMatches(titleEl, command.name.slice(prefix), matches, -prefix);

    const hotkey = this.hotkeyOf(command.id);
    if (!hotkey && !item.pinned) return;
    const auxEl = el.createDiv('suggestion-aux');
    if (item.pinned) {
      const flairEl = auxEl.createSpan({ cls: 'suggestion-flair', attr: { 'aria-label': t('pinned'), role: 'img' } });
      setIcon(flairEl, 'lucide-pin');
    }
    if (hotkey) auxEl.createEl('kbd', { cls: 'suggestion-hotkey', text: hotkey });
  }

  private hotkeyOf(id: string): string {
    try {
      return String(asInternal(this.app).hotkeyManager.printHotkeyForCommand(id) ?? '');
    } catch {
      return '';
    }
  }

  onChooseSuggestion(item: RankedCommand<Command>, evt: MouseEvent | KeyboardEvent): void {
    this.host.run(item.command, evt);
  }
}
