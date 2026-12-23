// The exported abstract `Editor` (design/compat/editor.md §2). Everything here is written only in
// terms of the abstract methods, so it works for any backing implementation; the CodeMirror-backed
// subclass is in ./cm-editor.
import type * as O from 'obsidian';

const BULLET_RE = /^(\s*(?:>\s*)*)([-*+])\s+/;
const NUMBER_RE = /^(\s*(?:>\s*)*)(\d+)([.)])\s+/;
const TASK_RE = /^(\s*(?:>\s*)*)(?:[-*+]|\d+[.)])\s+\[(.)\]\s/;
const QUOTE_RE = /^(\s*)>\s?/;
const HEADING_RE = /^(\s*)(#{1,6})(?:\s+|$)/;
const LIST_PREFIX_RE = /^(\s*(?:>\s*)*)((?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?/;

export abstract class Editor implements O.Editor {
  getDoc(): this {
    return this;
  }
  abstract refresh(): void;
  abstract getValue(): string;
  abstract setValue(content: string): void;
  abstract getLine(line: number): string;
  setLine(n: number, text: string): void {
    this.replaceRange(text, { line: n, ch: 0 }, { line: n, ch: this.getLine(n).length });
  }
  abstract lineCount(): number;
  abstract lastLine(): number;
  abstract getSelection(): string;
  somethingSelected(): boolean {
    return !!this.getSelection();
  }
  abstract getRange(from: O.EditorPosition, to: O.EditorPosition): string;
  abstract replaceSelection(replacement: string, origin?: string): void;
  abstract replaceRange(replacement: string, from: O.EditorPosition, to?: O.EditorPosition, origin?: string): void;
  abstract getCursor(side?: 'from' | 'to' | 'head' | 'anchor'): O.EditorPosition;
  abstract listSelections(): O.EditorSelection[];
  setCursor(pos: O.EditorPosition | number, ch?: number): void {
    // The number form with `ch` omitted lands at the line end (the non-finite `ch` rule).
    if (typeof pos == 'number') this.setSelection({ line: pos, ch: ch as number });
    else this.setSelection(pos);
  }
  abstract setSelection(anchor: O.EditorPosition, head?: O.EditorPosition): void;
  abstract setSelections(ranges: O.EditorSelectionOrCaret[], main?: number): void;
  abstract focus(): void;
  abstract blur(): void;
  abstract hasFocus(): boolean;
  abstract getScrollInfo(): { top: number; left: number };
  abstract scrollTo(x?: number | null, y?: number | null): void;
  abstract scrollIntoView(range: O.EditorRange, center?: boolean): void;
  abstract undo(): void;
  abstract redo(): void;
  abstract exec(command: O.EditorCommandName): void;
  abstract transaction(tx: O.EditorTransaction, origin?: string): void;
  abstract wordAt(pos: O.EditorPosition): O.EditorRange | null;
  abstract posToOffset(pos: O.EditorPosition): number;
  abstract offsetToPos(offset: number): O.EditorPosition;

  processLines<T>(
    read: (line: number, lineText: string) => T | null,
    write: (line: number, lineText: string, value: T | null) => O.EditorChange | void,
    ignoreEmpty: boolean = true,
  ): void {
    const lines = this.selectedLines(ignoreEmpty);
    const values = new Map<number, T | null>();
    for (const line of lines) values.set(line, read(line, this.getLine(line)));
    const changes: O.EditorChange[] = [];
    for (const line of lines) {
      const value = values.get(line) ?? null;
      if (ignoreEmpty && value === null) continue;
      const change = write(line, this.getLine(line), value);
      if (change) changes.push(change);
    }
    if (!changes.length) return;
    const selections = this.listSelections();
    const first = changes[0]!;
    const only = selections.length == 1 ? selections[0]! : null;
    // A prefix inserted at a caret in column 0 ends up before the caret.
    if (
      only &&
      only.anchor.line == only.head.line &&
      only.anchor.ch == only.head.ch &&
      only.head.ch == 0 &&
      only.head.line == first.from.line
    ) {
      const to = first.to ?? first.from;
      const removed = to.line == first.from.line ? to.ch - first.from.ch : 0;
      const delta = first.text.length - removed;
      this.transaction({ changes, selection: { from: { line: only.head.line, ch: Math.max(0, delta) } } });
      return;
    }
    this.transaction({ changes });
  }

  /** 0-based numbers of the lines covered by the selections, ascending; blank lines skipped for a multi-line span. */
  private selectedLines(ignoreEmpty: boolean): number[] {
    const covered = new Set<number>();
    for (const selection of this.listSelections()) {
      const from = Math.min(selection.anchor.line, selection.head.line);
      const to = Math.max(selection.anchor.line, selection.head.line);
      for (let line = from; line <= to; line++) covered.add(line);
    }
    let lines = [...covered].sort((a, b) => a - b);
    if (ignoreEmpty && lines.length > 1) lines = lines.filter((line) => this.getLine(line).trim() != '');
    return lines;
  }

  /** Calls `callback(line, text)` for every selected line; a returned change is collected and applied in one transaction. */
  iterateSelectedLines(callback: (line: number, text: string) => O.EditorChange | void, ignoreEmpty: boolean = true): void {
    this.processLines<true>(
      () => true,
      (line, text) => callback(line, text),
      ignoreEmpty,
    );
  }

  /** Whether `test` holds for every selected line (blank lines of a multi-line selection are skipped). */
  everyLine(test: (line: number, text: string) => boolean): boolean {
    const lines = this.selectedLines(true);
    return lines.length > 0 && lines.every((line) => test(line, this.getLine(line)));
  }

  /** Appends at the document end and moves the caret there. */
  insertText(text: string): void {
    const last = this.lastLine();
    const end = { line: last, ch: this.getLine(last).length };
    this.replaceRange(text, end);
    const newLast = this.lastLine();
    this.setCursor({ line: newLast, ch: this.getLine(newLast).length });
  }

  // --- Headings -------------------------------------------------------------------------------

  /** Heading level shared by every selected line, `0` when they differ or are no headings. */
  getSelectionHeadingLevel(): number {
    let level = -1;
    for (const line of this.selectedLines(true)) {
      const m = HEADING_RE.exec(this.getLine(line));
      const current = m ? m[2]!.length : 0;
      if (level == -1) level = current;
      else if (level != current) return 0;
    }
    return Math.max(level, 0);
  }

  /** Makes every selected line a heading of `level`; `0` removes the marker. */
  setHeading(level: number): void {
    this.iterateSelectedLines((line, text) => {
      const m = HEADING_RE.exec(text);
      const indent = m ? m[1]! : /^\s*/.exec(text)![0];
      const bodyStart = m ? m[0].length : indent.length;
      const marker = level > 0 ? '#'.repeat(Math.min(level, 6)) + ' ' : '';
      if (text.slice(indent.length, bodyStart) == marker) return;
      return { from: { line, ch: indent.length }, to: { line, ch: bodyStart }, text: marker };
    }, false);
  }

  // --- Quotes and lists -----------------------------------------------------------------------

  isSelectionBlockquote(): boolean {
    return this.everyLine((_, text) => QUOTE_RE.test(text));
  }
  isSelectionBulletList(): boolean {
    return this.everyLine((_, text) => BULLET_RE.test(text) && !TASK_RE.test(text));
  }
  isSelectionNumberList(): boolean {
    return this.everyLine((_, text) => NUMBER_RE.test(text));
  }
  isSelectionCheckedTask(): boolean {
    return this.everyLine((_, text) => {
      const m = TASK_RE.exec(text);
      return !!m && m[2] != ' ';
    });
  }

  toggleBlockquote(): void {
    const remove = this.isSelectionBlockquote();
    this.iterateSelectedLines((line, text) => {
      const m = QUOTE_RE.exec(text);
      if (remove) return m ? { from: { line, ch: m[1]!.length }, to: { line, ch: m[0].length }, text: '' } : undefined;
      return { from: { line, ch: 0 }, text: '> ' };
    }, false);
  }

  toggleBulletList(): void {
    const remove = this.isSelectionBulletList();
    this.iterateSelectedLines((line, text) => {
      const m = LIST_PREFIX_RE.exec(text)!;
      const indent = m[1]!.length;
      if (remove) return { from: { line, ch: indent }, to: { line, ch: m[0].length }, text: '' };
      return { from: { line, ch: indent }, to: { line, ch: m[0].length }, text: '- ' };
    });
  }

  toggleNumberList(): void {
    const remove = this.isSelectionNumberList();
    let counter = 0;
    this.iterateSelectedLines((line, text) => {
      const m = LIST_PREFIX_RE.exec(text)!;
      const indent = m[1]!.length;
      if (remove) return { from: { line, ch: indent }, to: { line, ch: m[0].length }, text: '' };
      counter++;
      return { from: { line, ch: indent }, to: { line, ch: m[0].length }, text: `${counter}. ` };
    });
  }

  /**
   * Without `cycle`: makes the lines tasks, or flips the status of existing tasks. With `cycle`:
   * plain text → bullet → open task → done task → plain text.
   */
  toggleCheckList(cycle?: boolean): void {
    const allChecked = this.isSelectionCheckedTask();
    this.iterateSelectedLines((line, text) => {
      const m = LIST_PREFIX_RE.exec(text)!;
      const indent = m[1]!.length;
      const task = TASK_RE.exec(text);
      const marker = /^(?:[-*+]|\d+[.)])/.exec(text.slice(indent))?.[0];
      if (task) {
        const boxAt = text.indexOf('[', indent);
        if (cycle && task[2] != ' ') return { from: { line, ch: indent }, to: { line, ch: m[0].length }, text: '' };
        const next = cycle ? 'x' : allChecked ? ' ' : task[2] == ' ' ? 'x' : task[2]!;
        if (next == task[2]) return;
        return { from: { line, ch: boxAt + 1 }, to: { line, ch: boxAt + 2 }, text: next };
      }
      if (marker) {
        if (cycle && !BULLET_RE.test(text)) return { from: { line, ch: indent }, to: { line, ch: m[0].length }, text: '- ' };
        return { from: { line, ch: m[0].length }, text: '[ ] ' };
      }
      return { from: { line, ch: indent }, text: cycle ? '- ' : '- [ ] ' };
    });
  }

  indentList(): void {
    this.exec('indentMore');
  }
  unindentList(): void {
    this.exec('indentLess');
  }

  // --- Blocks ---------------------------------------------------------------------------------

  /** Wraps the selected lines (or inserts an empty pair) with `open` and `close` on their own lines. */
  protected wrapSelectedLines(open: string, close: string, caret: 'inside' | 'open-end'): void {
    const from = this.getCursor('from'), to = this.getCursor('to');
    const firstLine = from.line, lastLine = to.line;
    const selected = from.line != to.line || from.ch != to.ch;
    const startText = this.getLine(firstLine);
    if (!selected && startText.trim() == '') {
      this.replaceRange(`${open}\n\n${close}`, { line: firstLine, ch: 0 }, { line: firstLine, ch: startText.length });
      this.setCursor(caret == 'open-end' ? { line: firstLine, ch: open.length } : { line: firstLine + 1, ch: 0 });
      return;
    }
    const endLength = this.getLine(lastLine).length;
    this.transaction({
      changes: [
        { from: { line: firstLine, ch: 0 }, text: `${open}\n` },
        { from: { line: lastLine, ch: endLength }, text: `\n${close}` },
      ],
    });
    this.setCursor(caret == 'open-end' ? { line: firstLine, ch: open.length } : { line: firstLine + 1, ch: 0 });
  }

  insertCodeblock(): void {
    this.wrapSelectedLines('```', '```', 'open-end');
  }

  insertMathBlock(): void {
    this.wrapSelectedLines('$$', '$$', 'inside');
  }

  insertCallout(): void {
    const from = this.getCursor('from'), to = this.getCursor('to');
    const changes: O.EditorChange[] = [{ from: { line: from.line, ch: 0 }, text: '> [!NOTE] Title\n' }];
    for (let line = from.line; line <= to.line; line++) changes.push({ from: { line, ch: 0 }, text: '> ' });
    this.transaction({ changes });
    // Select the placeholder title so that typing replaces it.
    this.setSelection({ line: from.line, ch: 10 }, { line: from.line, ch: 15 });
  }

  // --- New lines ------------------------------------------------------------------------------

  /** Plain line break at every cursor, no indentation. */
  newlineOnly(): void {
    this.replaceSelection('\n', 'input');
  }

  /** Line break that keeps the current line's leading white space. */
  newlineAndIndentOnly(): void {
    const cursor = this.getCursor('from');
    const indent = /^[ \t]*/.exec(this.getLine(cursor.line))![0];
    this.replaceSelection('\n' + indent.slice(0, Math.min(indent.length, cursor.ch)), 'input');
  }

  /**
   * Line break that continues a list item, task or quote: the next line starts with the same
   * marker (numbers count up, tasks start unchecked); on an empty item the marker is removed
   * instead.
   */
  newlineAndIndentContinueMarkdownList(): void {
    const from = this.getCursor('from'), to = this.getCursor('to');
    const text = this.getLine(from.line);
    const m = /^(\s*)((?:>\s*)*)((?:[-*+]|(\d+)([.)]))\s+(?:\[(.)\]\s+)?)?/.exec(text)!;
    const marker = m[3] ?? '';
    const prefixLength = m[0].length;
    if ((!marker && !m[2]) || from.ch < prefixLength || from.line != to.line) {
      this.newlineAndIndentOnly();
      return;
    }
    if (text.slice(prefixLength).trim() == '' && to.ch >= text.length) {
      // An empty item ends the list: drop the marker (one quote level for a bare quote line).
      const keep = marker ? m[1]! + m[2]! : m[1]! + m[2]!.replace(/>\s*$/, '');
      this.replaceRange(keep.trimEnd() == '' ? '' : keep, { line: from.line, ch: 0 }, { line: from.line, ch: text.length }, 'input');
      return;
    }
    let next = marker;
    if (m[4]) next = marker.replace(/^\d+/, String(Number(m[4]) + 1));
    if (m[6] !== undefined) next = next.replace(/\[.\]/, '[ ]');
    this.replaceRange('\n' + m[1]! + m[2]! + next, from, to, 'input');
    this.setCursor({ line: from.line + 1, ch: (m[1]! + m[2]! + next).length });
  }
}
