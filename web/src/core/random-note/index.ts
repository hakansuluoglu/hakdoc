// The random note core plugin: opens a note picked at random.
import { Keymap, Notice, Plugin } from '@obsidian';
import type { InternalPluginDefinition } from '@obsidian/internal';
import { asInternal } from '@obsidian/internal';
import type * as O from 'obsidian';

const STRINGS = {
  name: 'Random note',
  description: 'Opens a note picked at random: a way to come across things you wrote long ago.',
  command: 'Open random note',
  none: 'There is no other note to open.',
} as const;

const COMMAND = 'random-note';
const ICON = 'lucide-dices';

/** One of `candidates`, never `current` while there is a choice. `random` returns a number in [0, 1). */
export function pickRandom<T>(candidates: T[], current: T | null, random: () => number = Math.random): T | null {
  const others = current === null ? candidates : candidates.filter((candidate) => candidate !== current);
  if (others.length === 0) return null;
  return others[Math.min(others.length - 1, Math.floor(random() * others.length))] as T;
}

export class RandomNotePlugin extends Plugin {
  async onload(): Promise<void> {
    // The reference id carries no plugin prefix.
    const commands = asInternal(this.app).commands;
    commands.addCommand({ id: COMMAND, name: `${STRINGS.name}: ${STRINGS.command}`, icon: ICON, callback: () => void this.openRandomNote() });
    this.register(() => commands.removeCommand(COMMAND));
    this.addRibbonIcon(ICON, STRINGS.command, (evt) => void this.openRandomNote(Keymap.isModEvent(evt)));
  }

  async openRandomNote(newLeaf: O.PaneType | boolean = false): Promise<O.TFile | null> {
    const file = pickRandom(this.app.vault.getMarkdownFiles(), this.app.workspace.getActiveFile());
    if (!file) {
      new Notice(STRINGS.none);
      return null;
    }
    await this.app.workspace.getLeaf(newLeaf).openFile(file, { active: true });
    return file;
  }
}

const definition: InternalPluginDefinition = {
  id: 'random-note',
  name: STRINGS.name,
  description: STRINGS.description,
  defaultOn: false,
  create: (app, manifest) => new RandomNotePlugin(app, manifest),
};
export default definition;
