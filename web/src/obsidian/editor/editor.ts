// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export abstract class Editor implements O.Editor {
  getDoc(): this {
    throw notImplemented('Editor.getDoc');
  }
  abstract refresh(): void;
  abstract getValue(): string;
  abstract setValue(content: string): void;
  abstract getLine(line: number): string;
  setLine(n: number, text: string): void {
    throw notImplemented('Editor.setLine');
  }
  abstract lineCount(): number;
  abstract lastLine(): number;
  abstract getSelection(): string;
  somethingSelected(): boolean {
    throw notImplemented('Editor.somethingSelected');
  }
  abstract getRange(from: O.EditorPosition, to: O.EditorPosition): string;
  abstract replaceSelection(replacement: string, origin?: string): void;
  abstract replaceRange(replacement: string, from: O.EditorPosition, to?: O.EditorPosition, origin?: string): void;
  abstract getCursor(side?: 'from' | 'to' | 'head' | 'anchor'): O.EditorPosition;
  abstract listSelections(): O.EditorSelection[];
  setCursor(pos: O.EditorPosition | number, ch?: number): void {
    throw notImplemented('Editor.setCursor');
  }
  abstract setSelection(anchor: O.EditorPosition, head?: O.EditorPosition): void;
  abstract setSelections(ranges: O.EditorSelectionOrCaret[], main?: number): void;
  abstract focus(): void;
  abstract blur(): void;
  abstract hasFocus(): boolean;
  abstract getScrollInfo(): { top: number; left: number; };
  abstract scrollTo(x?: number | null, y?: number | null): void;
  abstract scrollIntoView(range: O.EditorRange, center?: boolean): void;
  abstract undo(): void;
  abstract redo(): void;
  abstract exec(command: O.EditorCommandName): void;
  abstract transaction(tx: O.EditorTransaction, origin?: string): void;
  abstract wordAt(pos: O.EditorPosition): O.EditorRange | null;
  abstract posToOffset(pos: O.EditorPosition): number;
  abstract offsetToPos(offset: number): O.EditorPosition;
  processLines<T>(read: (line: number, lineText: string) => T | null, write: (line: number, lineText: string, value: T | null) => O.EditorChange | void, ignoreEmpty?: boolean): void {
    throw notImplemented('Editor.processLines');
  }
}
