import { extractMetadata } from '../../../shared/markdown/index.ts';
import { ToolFailure } from '../errors.ts';
import {
  changedSinceRead,
  changeSummary,
  checkContentSize,
  readTextFile,
  STALE_MESSAGE,
  type TextFile,
  type ToolChange,
  type ToolContext,
} from './common.ts';

function applied(vaultPath: string, extra: Record<string, unknown> = {}): (changeId: string) => Record<string, unknown> {
  return (changeId) => ({ status: 'applied', path: vaultPath, ...extra, change_id: changeId });
}

async function existingFile(ctx: ToolContext, vaultPath: string): Promise<TextFile | null> {
  const stat = await ctx.vault.stat(vaultPath);
  if (!stat) return null;
  return readTextFile(ctx, vaultPath);
}

function modifyPlan(file: TextFile, after: string, extra: Record<string, unknown> = {}): ToolChange {
  return {
    kind: 'change',
    files: [{ op: 'modify', path: file.path, before: file.bytes, beforeMtime: file.mtime, after }],
    summary: (files) => changeSummary('Edit', file.path, files),
    result: applied(file.path, extra),
  };
}

function createPlan(vaultPath: string, after: string, extra: Record<string, unknown> = {}): ToolChange {
  return {
    kind: 'change',
    files: [{ op: 'create', path: vaultPath, before: null, beforeMtime: 0, after }],
    summary: (files) => changeSummary('Create', vaultPath, files),
    result: applied(vaultPath, extra),
  };
}

export async function writeNote(
  ctx: ToolContext,
  input: { path: string; content: string; if_exists?: 'error' | 'overwrite' },
): Promise<ToolChange> {
  const vaultPath = await ctx.paths.resolve(input.path, 'write');
  checkContentSize(input.content, vaultPath);
  const file = await existingFile(ctx, vaultPath);
  if (!file) return createPlan(vaultPath, input.content);
  if (input.if_exists !== 'overwrite') {
    throw new ToolFailure(`${vaultPath} already exists. Use edit_note to change it, or pass if_exists "overwrite" to replace its whole content.`);
  }
  // Replacing a note wholesale on the strength of an outdated read would silently drop what was added since.
  if (changedSinceRead(ctx, file)) throw new ToolFailure(STALE_MESSAGE);
  if (file.text === input.content) throw new ToolFailure(`${vaultPath} already has exactly this content.`);
  return modifyPlan(file, input.content);
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++;
  return count;
}

export async function editNote(
  ctx: ToolContext,
  input: { path: string; edits: Array<{ old_text: string; new_text: string; replace_all?: boolean }> },
): Promise<ToolChange> {
  const vaultPath = await ctx.paths.resolve(input.path, 'write');
  const file = await existingFile(ctx, vaultPath);
  if (!file) throw new ToolFailure(`${vaultPath} does not exist. Use write_note to create it.`);
  let text = file.text;
  for (const [i, edit] of input.edits.entries()) {
    if (edit.old_text === '') throw new ToolFailure(`edits[${i}].old_text is empty; give the exact text to replace.`);
    const count = countOccurrences(text, edit.old_text);
    if (count === 0) {
      throw new ToolFailure(`edits[${i}].old_text was not found in ${vaultPath} (0 matches). Nothing was changed. Read the note again and copy the text exactly.`);
    }
    if (count > 1 && !edit.replace_all) {
      throw new ToolFailure(`edits[${i}].old_text occurs ${count} times in ${vaultPath}. Nothing was changed. Include more surrounding text so it is unique, or set replace_all.`);
    }
    // Split and join, not `replace`: the replacement must be taken literally ("$1" is just text).
    text = edit.replace_all ? text.split(edit.old_text).join(edit.new_text) : text.replace(edit.old_text, () => edit.new_text);
  }
  if (text === file.text) throw new ToolFailure(`The edits leave ${vaultPath} unchanged.`);
  checkContentSize(text, vaultPath);
  return modifyPlan(file, text);
}

function withoutTrailingNewlines(text: string): string {
  // A loop, not /(\r?\n)+$/: the pattern backtracks quadratically over a long run of line breaks
  // that is followed by other text, and this runs on tool input before any size check.
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 10) {
    end--;
    if (end > 0 && text.charCodeAt(end - 1) === 13) end--;
  }
  return text.slice(0, end);
}

/**
 * `text` with `addition` appended: at the end, or at the end of the section under `heading`
 * (created at the end of the note when it does not exist). Exactly one line break separates the
 * existing text from the addition, and the note keeps a final newline.
 */
export function appendMarkdown(text: string, addition: string, heading?: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const added = withoutTrailingNewlines(addition);
  const wanted = heading?.trim();
  if (!wanted) {
    const body = withoutTrailingNewlines(text);
    return (body === '' ? '' : body + eol) + added + eol;
  }

  let headings: Array<{ level: number; text: string; line: number }> = [];
  try {
    headings = (extractMetadata(text).headings ?? []).map((item) => ({ level: item.level, text: item.heading, line: item.position.start.line }));
  } catch {
    headings = [];
  }
  const target = headings.find((item) => item.text.trim().toLowerCase() === wanted.toLowerCase());
  if (!target) {
    const body = withoutTrailingNewlines(text);
    return (body === '' ? '' : body + eol + eol) + `## ${wanted}` + eol + eol + added + eol;
  }

  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  // The section runs to the next heading of the same or a higher level, or to the end of the note.
  const next = headings.find((item) => item.line > target.line && item.level <= target.level);
  const sectionEnd = next ? next.line : lines.length;
  let lastContent = sectionEnd - 1;
  while (lastContent > target.line && (lines[lastContent] ?? '').trim() === '') lastContent--;
  const head = lines.slice(0, lastContent + 1);
  // Directly under an otherwise empty heading, keep the customary blank line after the heading.
  if (lastContent === target.line) head.push('');
  const tail = next ? ['', ...lines.slice(sectionEnd)] : [''];
  return [...head, ...added.split(/\r?\n/), ...tail].join(eol);
}

export async function appendToNote(
  ctx: ToolContext,
  input: { path: string; content: string; heading?: string },
): Promise<ToolChange> {
  const vaultPath = await ctx.paths.resolve(input.path, 'write');
  if (input.content.trim() === '') throw new ToolFailure('content must not be empty.');
  const file = await existingFile(ctx, vaultPath);
  const after = appendMarkdown(file?.text ?? '', input.content, input.heading);
  checkContentSize(after, vaultPath);
  return file ? modifyPlan(file, after) : createPlan(vaultPath, after);
}

export { applied, createPlan, existingFile, modifyPlan };
