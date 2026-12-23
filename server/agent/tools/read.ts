import { sha256 } from '../changes.ts';
import { ToolFailure } from '../errors.ts';
import {
  isInFolder,
  MAX_READ_CHARS,
  MAX_TOOL_RESULT_CHARS,
  output,
  readTextFile,
  type ToolContext,
  type ToolOutput,
} from './common.ts';

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const offset = /^\d{1,9}$/.test(cursor) ? Number(cursor) : NaN;
  if (!Number.isInteger(offset)) throw new ToolFailure('cursor is not a cursor returned by list_files.');
  return offset;
}

export async function listFiles(
  ctx: ToolContext,
  input: { folder?: string; recursive?: boolean; limit?: number; cursor?: string },
): Promise<ToolOutput> {
  const folder = await ctx.paths.resolve(input.folder ?? '', 'folder', 'folder');
  if (folder !== '') {
    const stat = await ctx.vault.stat(folder);
    if (!stat) throw new ToolFailure(`${folder} does not exist.`);
    if (stat.type !== 'folder') throw new ToolFailure(`${folder} is a file, not a folder.`);
  }
  const recursive = input.recursive ?? false;
  const limit = input.limit ?? 200;
  const start = decodeCursor(input.cursor);

  const candidates = (await ctx.vault.tree())
    .filter((entry) => isInFolder(entry.path, folder, recursive) && ctx.paths.isLexicallyVisible(entry.path))
    // Folders first, then files, each sorted by name.
    .sort((a, b) => (a.type === b.type ? (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : a.type === 'folder' ? -1 : 1));

  const entries: Array<{ path: string; type: 'file' | 'folder'; size: number; mtime: number }> = [];
  const nextIndex: number[] = [];
  let index = start;
  while (entries.length < limit && index < candidates.length) {
    const entry = candidates[index++];
    // The realpath check runs only for what is returned: a link into a hidden folder is skipped.
    if (entry && (await ctx.paths.isVisible(entry.path))) {
      entries.push({ path: entry.path, type: entry.type, size: entry.size, mtime: entry.mtime });
      nextIndex.push(index);
    }
  }
  let truncated = index < candidates.length;
  const build = (): string =>
    JSON.stringify({ entries, truncated, ...(truncated ? { cursor: String(nextIndex[entries.length - 1] ?? start) } : {}) });
  let content = build();
  while (content.length > MAX_TOOL_RESULT_CHARS && entries.length > 1) {
    entries.length = Math.max(1, Math.floor(entries.length * 0.8));
    truncated = true;
    content = build();
  }
  return { kind: 'output', content, summary: `Listed ${folder || 'the vault root'} (${entries.length} entries${truncated ? ', more available' : ''})` };
}

export async function readNote(
  ctx: ToolContext,
  input: { path: string; start_line?: number; end_line?: number },
): Promise<ToolOutput> {
  const vaultPath = await ctx.paths.resolve(input.path, 'read');
  const file = await readTextFile(ctx, vaultPath);
  ctx.readHashes.set(vaultPath, sha256(file.bytes));

  const lines = file.text.split('\n');
  const endsWithNewline = file.text.endsWith('\n');
  if (endsWithNewline) lines.pop();
  const totalLines = lines.length;
  const startLine = input.start_line ?? 1;
  const requestedEnd = Math.min(input.end_line ?? totalLines, totalLines);
  if (totalLines > 0 && startLine > totalLines) {
    throw new ToolFailure(`start_line ${startLine} is past the end of ${vaultPath}, which has ${totalLines} lines.`);
  }
  if (input.end_line !== undefined && input.end_line < startLine) {
    throw new ToolFailure('end_line must not be smaller than start_line.');
  }

  const shape = (content: string, endLine: number, truncated: boolean): string =>
    JSON.stringify({
      path: vaultPath,
      mtime: file.mtime,
      total_lines: totalLines,
      start_line: totalLines === 0 ? 0 : startLine,
      end_line: endLine,
      truncated,
      content,
    });

  let budget = MAX_READ_CHARS;
  for (;;) {
    let endLine = startLine - 1;
    let used = 0;
    while (endLine < requestedEnd) {
      const length = (lines[endLine]?.length ?? 0) + 1;
      // Always at least one line, even one that alone is over the budget (cut below).
      if (endLine > startLine - 1 && used + length > budget) break;
      used += length;
      endLine++;
    }
    let content = lines.slice(startLine - 1, endLine).join('\n');
    let truncated = endLine < requestedEnd;
    if (content.length > budget) {
      // One line longer than the whole budget: return its beginning and say so.
      content = content.slice(0, budget);
      truncated = true;
    } else if (endLine < totalLines || (endLine === totalLines && endsWithNewline && totalLines > 0)) {
      content += '\n';
    }
    const result = shape(content, endLine, truncated);
    if (result.length <= MAX_TOOL_RESULT_CHARS || budget <= 1_000) {
      const range = startLine === 1 && endLine === totalLines ? `${totalLines} lines` : `lines ${startLine}-${endLine} of ${totalLines}`;
      return { kind: 'output', content: result, summary: `Read ${vaultPath} (${range})` };
    }
    // Text full of characters that JSON escapes grows past the result cap: take less of it.
    budget = Math.floor(budget * 0.7);
  }
}

export { output };
