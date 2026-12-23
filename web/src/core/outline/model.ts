// The outline as data: the heading tree, which heading a scroll position belongs to, and moving a
// heading's section inside the note text. DOM-free.

export interface OutlineHeading {
  /** Source text between the heading markers (Markdown intact). */
  heading: string;
  level: number;
  /** First line of the heading. */
  line: number;
  /** Last line of the heading (a setext heading has two). */
  endLine: number;
}

export interface OutlineNode {
  heading: OutlineHeading;
  /** Index in the flat heading list. */
  index: number;
  children: OutlineNode[];
}

/** Nests the headings: each one under the nearest earlier heading of a lower level. */
export function buildOutline(headings: OutlineHeading[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  headings.forEach((heading, index) => {
    const node: OutlineNode = { heading, index, children: [] };
    while (stack.length > 0 && (stack[stack.length - 1] as OutlineNode).heading.level >= heading.level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  });
  return roots;
}

/** Equal for two heading lists that draw the same tree; line numbers are not part of it. */
export function outlineSignature(headings: OutlineHeading[]): string {
  return headings.map((heading) => `${heading.level}\u0001${heading.heading}`).join('\u0002');
}

/**
 * Identifies a heading across edits of the note: its level, its text and which occurrence of that
 * pair it is. Folded state is kept under it.
 */
export function headingKeys(headings: OutlineHeading[]): string[] {
  const seen = new Map<string, number>();
  return headings.map((heading) => {
    const base = `${heading.level}\u0001${heading.heading}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return `${base}\u0001${count}`;
  });
}

/** The heading the reader is in when `line` is at the top of the view: the last one at or above it; `-1` before the first. */
export function currentHeadingIndex(headings: OutlineHeading[], line: number): number {
  let low = 0;
  let high = headings.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((headings[mid] as OutlineHeading).line <= line) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** Keeps the nodes whose text contains `query` (case-insensitive) together with their ancestors. */
export function filterOutline(nodes: OutlineNode[], query: string, textOf: (heading: OutlineHeading) => string): OutlineNode[] {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === '') return nodes;
  const visit = (node: OutlineNode): OutlineNode | null => {
    const children = node.children.map(visit).filter((child): child is OutlineNode => child !== null);
    if (children.length === 0 && !textOf(node.heading).toLocaleLowerCase().includes(needle)) return null;
    return { heading: node.heading, index: node.index, children };
  };
  return nodes.map(visit).filter((node): node is OutlineNode => node !== null);
}

/** Index one past the last heading that belongs to the section of heading `index`. */
export function sectionEndIndex(headings: OutlineHeading[], index: number): number {
  const level = (headings[index] as OutlineHeading).level;
  let end = index + 1;
  while (end < headings.length && (headings[end] as OutlineHeading).level > level) end++;
  return end;
}

/** The sibling a section would swap places with when moved up (`-1`) or down (`1`); `-1` when it is at the edge of its parent. */
export function siblingIndex(headings: OutlineHeading[], index: number, direction: -1 | 1): number {
  const level = (headings[index] as OutlineHeading).level;
  if (direction === 1) {
    const next = sectionEndIndex(headings, index);
    return next < headings.length && (headings[next] as OutlineHeading).level === level ? next : -1;
  }
  for (let i = index - 1; i >= 0; i--) {
    const other = (headings[i] as OutlineHeading).level;
    if (other === level) return i;
    if (other < level) return -1;
  }
  return -1;
}

/** Whether dropping section `index` on heading `target` would do anything sensible. */
export function canMoveSection(headings: OutlineHeading[], index: number, target: number): boolean {
  if (index < 0 || target < 0 || index >= headings.length || target >= headings.length) return false;
  // Not onto itself or into its own subsections.
  return target < index || target >= sectionEndIndex(headings, index);
}

/**
 * Moves the section of heading `index` (the heading and everything up to the next heading of the
 * same or a higher level) so that it stands directly before heading `target`, or after that
 * heading's whole section. Returns the new text, or `null` when the move is not possible or
 * changes nothing.
 */
export function moveSection(text: string, headings: OutlineHeading[], index: number, target: number, where: 'before' | 'after'): string | null {
  if (!canMoveSection(headings, index, target)) return null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const hadFinalNewline = /\n$/.test(text);
  const lines = text.split(/\r?\n/);
  if (hadFinalNewline) lines.pop();
  const startLine = (i: number): number => (i < headings.length ? (headings[i] as OutlineHeading).line : lines.length);
  const from = startLine(index);
  const to = startLine(sectionEndIndex(headings, index));
  const followingIndex = where === 'before' ? target : sectionEndIndex(headings, target);
  const insertAt = startLine(followingIndex);
  if (insertAt === from || insertAt === to) return null;

  const isBlank = (line: string | undefined): boolean => line !== undefined && line.trim() === '';
  const trailingBlanks = (list: string[]): number => {
    let count = 0;
    while (count < list.length && isBlank(list[list.length - 1 - count])) count++;
    return count;
  };
  const isSetext = (i: number): boolean => i < headings.length && (headings[i] as OutlineHeading).endLine > (headings[i] as OutlineHeading).line;

  // Blank lines after a section separate it from the next one; they travel with the section. The
  // last section of the note has none of its own and takes the separator that stood before it.
  const block = lines.slice(from, to);
  const endBlanks = trailingBlanks(lines);
  const content = block.slice(0, block.length - trailingBlanks(block));
  let separator = to === lines.length ? trailingBlanks(lines.slice(0, from)) : trailingBlanks(block);

  const rest = lines.slice(0, from).concat(lines.slice(to));
  const at = insertAt > from ? insertAt - block.length : insertAt;
  let before = rest.slice(0, at);
  const after = rest.slice(at);
  let out: string[];
  if (after.some((line) => !isBlank(line))) {
    // A setext heading would swallow a paragraph line standing directly above it.
    if (separator === 0 && isSetext(followingIndex)) separator = 1;
    const lead = before.length > 0 && trailingBlanks(before) === 0 && isSetext(index) ? [''] : [];
    out = before.concat(lead, content, new Array<string>(separator).fill(''), after);
  } else {
    before = before.slice(0, before.length - trailingBlanks(before));
    if (separator === 0 && isSetext(index)) separator = 1;
    out = before.concat(new Array<string>(before.length > 0 ? separator : 0).fill(''), content);
  }
  out = out.slice(0, out.length - trailingBlanks(out)).concat(new Array<string>(endBlanks).fill(''));
  const result = out.join(eol) + (hadFinalNewline ? eol : '');
  return result === text ? null : result;
}
