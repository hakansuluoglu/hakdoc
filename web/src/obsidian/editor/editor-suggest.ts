// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { PopoverSuggest } from '../ui/suggest';
import { notImplemented } from '../not-implemented';

export abstract class EditorSuggest<T> extends PopoverSuggest<T> implements O.EditorSuggest<T> {
  context!: O.EditorSuggestContext | null;
  limit!: number;
  constructor(app: O.App) {
    super(app);
  }
  setInstructions(instructions: O.Instruction[]): void {
    throw notImplemented('EditorSuggest.setInstructions');
  }
  abstract onTrigger(cursor: O.EditorPosition, editor: O.Editor, file: O.TFile | null): O.EditorSuggestTriggerInfo | null;
  abstract getSuggestions(context: O.EditorSuggestContext): T[] | Promise<T[]>;
}
