import type * as O from 'obsidian';
import { Keymap, keymapContext, Scope } from '../../obsidian/base/keymap';
import { Platform } from '../../obsidian/base/platform';
import { setIcon } from '../../obsidian/icons/icons';
import type * as I from '../../obsidian/internal';
import { formatHotkey } from '../../obsidian/plugin/hotkeys';
import { Setting } from '../../obsidian/ui/setting';
import { t } from '../strings';
import { BuiltinSettingTab } from './base';

/** A chord as one comparable string: compiled modifiers plus the lower-cased key. */
function chordId(hotkey: O.Hotkey): string {
  return `${Keymap.compileModifiers(hotkey.modifiers ?? [])}|${String(hotkey.key).toLowerCase()}`;
}

/** The hotkey a key press stands for, or `null` while only modifier keys are down. */
export function hotkeyFromEvent(evt: KeyboardEvent): O.Hotkey | null {
  if (Keymap.isModifierKey(evt.key)) return null;
  const modifiers: O.Modifier[] = [];
  // `Mod` is the platform's primary modifier; the other one is stored under its own name.
  if (Platform.isMacOS ? evt.metaKey : evt.ctrlKey) modifiers.push('Mod');
  if (Platform.isMacOS ? evt.ctrlKey : evt.metaKey) modifiers.push(Platform.isMacOS ? 'Ctrl' : 'Meta');
  if (evt.altKey) modifiers.push('Alt');
  if (evt.shiftKey) modifiers.push('Shift');
  // The virtual key: the physical letter or digit when Shift or Alt changed the character produced.
  const key = keymapContext(evt).vkey || evt.key;
  return { modifiers, key: key.length === 1 ? key.toUpperCase() : key };
}

function activate(el: HTMLElement, run: () => void): void {
  el.addEventListener('click', (evt) => {
    evt.stopPropagation();
    run();
  });
  el.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter' || evt.key === ' ') {
      evt.preventDefault();
      evt.stopPropagation();
      run();
    }
  });
}

/** The "Hotkeys" tab: search, record a chord, see conflicts, restore defaults (vault-format §1.5). */
export class HotkeysSettingTab extends BuiltinSettingTab {
  query: string;
  onlyConflicts: boolean;
  listEl: HTMLElement | null;
  countEl: HTMLElement | null;
  /** Command currently recording a chord, with the scope that swallows keys meanwhile. */
  recording: { id: string; scope: Scope } | null;

  constructor(app: I.AppInternal) {
    super(app, 'hotkeys', t('tab.hotkeys'), 'lucide-keyboard');
    this.query = '';
    this.onlyConflicts = false;
    this.listEl = null;
    this.countEl = null;
    this.recording = null;
  }

  hide(): void {
    this.stopRecording();
  }

  private effective(id: string): O.Hotkey[] {
    const manager = this.app.hotkeyManager;
    return manager.getHotkeys(id) ?? manager.getDefaultHotkeys(id) ?? [];
  }

  /** Chord -> ids of the commands bound to it. */
  private chordTable(): Map<string, string[]> {
    const table = new Map<string, string[]>();
    for (const id of Object.keys(this.app.commands.commands)) {
      for (const hotkey of this.effective(id)) {
        const key = chordId(hotkey);
        table.set(key, [...(table.get(key) ?? []), id]);
      }
    }
    return table;
  }

  display(): void {
    const { containerEl } = this;
    this.stopRecording();
    containerEl.empty();
    const header = new Setting(containerEl).setName(t('tab.hotkeys')).setHeading();
    this.countEl = header.descEl;
    header.addSearch((search) =>
      search
        .setPlaceholder(t('hotkeys.search'))
        .setValue(this.query)
        .onChange((value) => {
          this.query = value;
          this.renderList();
        }),
    );
    header.addExtraButton((button) =>
      button
        .setIcon('lucide-triangle-alert')
        .setTooltip(t('hotkeys.conflict-filter'))
        .onClick(() => {
          this.onlyConflicts = !this.onlyConflicts;
          button.extraSettingsEl.toggleClass('is-active', this.onlyConflicts);
          button.extraSettingsEl.setAttr('aria-pressed', String(this.onlyConflicts));
          this.renderList();
        }),
    );
    this.listEl = containerEl.createDiv('hotkey-list-container');
    this.renderList();
  }

  private renderList(): void {
    const listEl = this.listEl;
    if (!listEl) return;
    listEl.empty();
    const commands = Object.values(this.app.commands.commands).sort((a, b) => a.name.localeCompare(b.name));
    const table = this.chordTable();
    const words = this.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const command of commands) {
      const hotkeys = this.effective(command.id);
      const conflicts = hotkeys.some((hotkey) => (table.get(chordId(hotkey)) ?? []).length > 1);
      if (this.onlyConflicts && !conflicts) continue;
      const haystack = `${command.name} ${command.id} ${hotkeys.map(formatHotkey).join(' ')}`.toLowerCase();
      if (!words.every((word) => haystack.includes(word))) continue;
      shown++;
      this.renderCommand(listEl, command, table);
    }
    this.countEl?.setText(t('hotkeys.count', { shown, total: commands.length }));
  }

  private renderCommand(listEl: HTMLElement, command: I.CommandInternal, table: Map<string, string[]>): void {
    const manager = this.app.hotkeyManager;
    const id = command.id;
    const setting = new Setting(listEl).setName(command.name);
    setting.settingEl.dataset.commandId = id;
    const hotkeysEl = setting.controlEl.createDiv('setting-command-hotkeys');
    const hotkeys = this.effective(id);
    if (this.recording?.id === id) {
      hotkeysEl.createSpan({ cls: 'setting-hotkey mod-active', text: t('hotkeys.recording') });
    } else if (hotkeys.length === 0) {
      hotkeysEl.createSpan({ cls: 'setting-hotkey mod-empty', text: t('hotkeys.blank') });
    }
    hotkeys.forEach((hotkey, index) => {
      const label = formatHotkey(hotkey);
      const span = hotkeysEl.createSpan({ cls: 'setting-hotkey', text: label });
      const others = (table.get(chordId(hotkey)) ?? []).filter((other) => other !== id);
      if (others.length > 0) {
        span.addClass('has-conflict');
        const name = this.app.commands.findCommand(others[0] as string)?.name ?? others[0];
        span.setAttr('aria-label', t('hotkeys.conflict', { command: String(name) }));
      }
      const remove = span.createSpan({
        cls: 'setting-hotkey-icon setting-delete-hotkey',
        attr: { 'aria-label': t('hotkeys.remove', { hotkey: label }), role: 'button', tabindex: '0' },
      });
      setIcon(remove, 'lucide-x');
      activate(remove, () => {
        // Removing a default leaves an override without it; `[]` means "no hotkey".
        manager.setHotkeys(
          id,
          hotkeys.filter((_, other) => other !== index),
        );
        void manager.save();
        this.renderList();
      });
    });
    if (manager.getHotkeys(id) !== undefined) {
      const restore = setting.controlEl.createSpan({
        cls: 'clickable-icon setting-restore-hotkey-button',
        attr: { 'aria-label': t('hotkeys.restore'), role: 'button', tabindex: '0' },
      });
      setIcon(restore, 'lucide-rotate-ccw');
      activate(restore, () => {
        manager.removeHotkeys(id);
        void manager.save();
        this.renderList();
      });
    }
    const add = setting.controlEl.createSpan({
      cls: 'clickable-icon setting-add-hotkey-button',
      attr: { 'aria-label': t('hotkeys.add'), role: 'button', tabindex: '0' },
    });
    setIcon(add, 'lucide-circle-plus');
    activate(add, () => this.startRecording(id));
  }

  startRecording(id: string): void {
    this.stopRecording();
    // A scope of its own on top of the stack: while it is there no key reaches the app's hotkeys
    // or the modal, so the chord being recorded cannot run a command.
    const scope = new Scope();
    scope.register(null, null, (evt) => {
      if (evt.key === 'Escape') {
        this.stopRecording();
        this.renderList();
        return false;
      }
      const hotkey = hotkeyFromEvent(evt);
      if (!hotkey) return false;
      const manager = this.app.hotkeyManager;
      const current = this.effective(id);
      if (!current.some((other) => chordId(other) === chordId(hotkey))) {
        manager.setHotkeys(id, [...current, hotkey]);
        void manager.save();
      }
      this.stopRecording();
      this.renderList();
      return false;
    });
    this.app.keymap.pushScope(scope);
    this.recording = { id, scope };
    this.renderList();
  }

  stopRecording(): void {
    if (!this.recording) return;
    this.app.keymap.popScope(this.recording.scope);
    this.recording = null;
  }
}
