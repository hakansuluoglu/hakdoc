// Unified diffs: parsing what the server sends with a change, building one in the page for the quick
// actions, and drawing either as rows of added, removed and unchanged lines.
import { structuredPatch } from 'diff';

export type DiffLineKind = 'add' | 'del' | 'ctx' | 'hunk';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** Line number in the old text (removed and unchanged lines). */
  oldNo?: number;
  /** Line number in the new text (added and unchanged lines). */
  newNo?: number;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Rows of a unified diff. File header lines are dropped; `\ No newline at end of file` too. */
export function parseUnifiedDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    const hunk = HUNK.exec(raw);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[3]);
      // A separator between hunks; the first one needs none.
      if (inHunk) lines.push({ kind: 'hunk', text: '' });
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    const mark = raw[0];
    const text = raw.slice(1);
    if (mark === '+') lines.push({ kind: 'add', text, newNo: newNo++ });
    else if (mark === '-') lines.push({ kind: 'del', text, oldNo: oldNo++ });
    else if (mark === ' ') lines.push({ kind: 'ctx', text, oldNo: oldNo++, newNo: newNo++ });
    // Anything else (`\ No newline…`, a cut-off last line, the trailing empty string) is not a row.
  }
  return lines;
}

/** The rows that turn `before` into `after`, with three lines of context. */
export function diffTexts(before: string, after: string): DiffLine[] {
  // A fragment of a note rarely ends in a line break; without one its last line would count as
  // changed as soon as anything follows it.
  const whole = (text: string): string => (text === '' || text.endsWith('\n') ? text : `${text}\n`);
  const patch = structuredPatch('a', 'b', whole(before), whole(after), undefined, undefined, { context: 3 });
  const lines: DiffLine[] = [];
  patch.hunks.forEach((hunk, index) => {
    if (index > 0) lines.push({ kind: 'hunk', text: '' });
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    for (const raw of hunk.lines) {
      const mark = raw[0];
      const text = raw.slice(1);
      if (mark === '+') lines.push({ kind: 'add', text, newNo: newNo++ });
      else if (mark === '-') lines.push({ kind: 'del', text, oldNo: oldNo++ });
      else if (mark === ' ') lines.push({ kind: 'ctx', text, oldNo: oldNo++, newNo: newNo++ });
    }
  });
  return lines;
}

const MARK: Record<DiffLineKind, string> = { add: '+', del: '−', ctx: ' ', hunk: '⋯' };
const WORD: Record<DiffLineKind, string> = { add: 'added', del: 'removed', ctx: '', hunk: '' };

/**
 * Draws the rows into `parent`. The sign column and a spoken prefix carry the meaning as well as the
 * colour, and each row keeps the text's own direction so right-to-left notes read correctly.
 */
export function renderDiff(parent: HTMLElement, lines: DiffLine[], label: string): HTMLElement {
  const el = parent.createDiv({ cls: 'hakdoc-agent-diff', attr: { role: 'group', 'aria-label': label, tabindex: '0' } });
  for (const line of lines) {
    const row = el.createDiv({ cls: `hakdoc-agent-diff-line mod-${line.kind}` });
    row.createSpan({ cls: 'hakdoc-agent-diff-mark', text: MARK[line.kind], attr: { 'aria-hidden': 'true' } });
    if (WORD[line.kind]) row.createSpan({ cls: 'hakdoc-agent-sr', text: `${WORD[line.kind]}: ` });
    row.createSpan({ cls: 'hakdoc-agent-diff-text', text: line.text, attr: { dir: 'auto' } });
  }
  return el;
}
