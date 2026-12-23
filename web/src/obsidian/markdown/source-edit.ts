// The few edits a reading view makes to the note's source: ticking a task, and rewriting the body
// of a code block for `ctx.replaceCode`. Pure text in, text out; `null` means "nothing to change".

/** `[start, end)` offsets of a 0-based line, without its line ending; `null` past the last line. */
export function lineRange(text: string, line: number): [start: number, end: number] | null {
  if (line < 0) return null;
  let start = 0;
  let current = 0;
  for (let index = 0; index <= text.length; index++) {
    const code = index < text.length ? text.charCodeAt(index) : -1;
    const isEnd = code === -1 || code === 10 || code === 13;
    if (!isEnd) continue;
    if (current === line) return [start, index];
    if (code === -1) return null;
    // CRLF is one line ending.
    if (code === 13 && text.charCodeAt(index + 1) === 10) index++;
    current++;
    start = index + 1;
  }
  return null;
}

// Quote markers and indentation, a list marker, then the status box.
const TASK = /^((?:\s|>)*(?:[-*+]|\d+[.)])\s+\[)(.)(\]\s)/u;

/**
 * Flips the task on a line: a space becomes `x`, anything else becomes a space
 * (design/compat/markdown.md §2.11).
 */
export function toggleTaskOnLine(text: string, line: number): string | null {
  const range = lineRange(text, line);
  if (!range) return null;
  const source = text.slice(range[0], range[1]);
  const match = TASK.exec(source);
  if (!match) return null;
  const status = match[2] === ' ' ? 'x' : ' ';
  return text.slice(0, range[0]) + match[1] + status + source.slice(match[1]!.length + match[2]!.length) + text.slice(range[1]);
}

const FENCE = /^((?:\s|>)*?)(`{3,}|~{3,})/;

/**
 * Replaces the content lines of the fenced code block whose opening fence is on `fenceLine`. The
 * new lines get the fence's own prefix (indentation, quote markers), so a block inside a list or a
 * quote stays there. `lastLine` bounds the search for the closing fence (the section's last line).
 */
export function replaceCodeBlock(text: string, fenceLine: number, lastLine: number, replacement: string): string | null {
  const open = lineRange(text, fenceLine);
  if (!open) return null;
  const match = FENCE.exec(text.slice(open[0], open[1]));
  // An indented code block has no fence to anchor on.
  if (!match) return null;
  const prefix = match[1] ?? '';
  const marker = match[2]!;
  const closing = new RegExp(`^(?:\\s|>)*${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`);

  let end: [number, number] | null = null;
  let contentEnd = open[1];
  for (let line = fenceLine + 1; line <= lastLine; line++) {
    const range = lineRange(text, line);
    if (!range) break;
    if (closing.test(text.slice(range[0], range[1]))) {
      end = range;
      break;
    }
    contentEnd = range[1];
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = replacement === '' ? '' : replacement.split(/\r?\n/).map((line) => prefix + line).join(eol) + eol;
  if (end) return text.slice(0, open[1]) + eol + body + text.slice(end[0]);
  // No closing fence: the block runs to the end of its section.
  return text.slice(0, open[1]) + eol + body.replace(/(?:\r?\n)$/, '') + text.slice(contentEnd);
}
