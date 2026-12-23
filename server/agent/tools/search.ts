import { searchVault } from '../../vault/search.ts';
import { ToolFailure } from '../errors.ts';
import { baseNameWithoutExtension, isInFolder, MAX_TOOL_RESULT_CHARS, type ToolContext, type ToolOutput } from './common.ts';
import { extensionOf, READ_EXTENSIONS } from './paths.ts';

interface Hit {
  path: string;
  name_match: boolean;
  matches: Array<{ line: number; text: string }>;
  /** Sort key only; not part of the result. */
  rank: number;
}

const MATCHES_PER_NOTE = 3;

export async function searchVaultTool(
  ctx: ToolContext,
  input: { query: string; scope?: 'content' | 'path' | 'tag'; folder?: string; limit?: number },
): Promise<ToolOutput> {
  const query = input.query.trim();
  if (query === '') throw new ToolFailure('query must not be empty.');
  const scope = input.scope ?? 'content';
  const limit = input.limit ?? 20;
  const folder = input.folder === undefined ? '' : await ctx.paths.resolve(input.folder, 'folder', 'folder');
  const inScope = (vaultPath: string): boolean =>
    ctx.paths.isLexicallyVisible(vaultPath) && (folder === '' || isInFolder(vaultPath, folder, true));

  let hits: Hit[];
  let sourceTruncated = false;
  if (scope === 'content') {
    const found = await searchVault(ctx.vault, query, { limit: 1000 });
    sourceTruncated = found.truncated;
    hits = [];
    for (const result of found.results) {
      if (!inScope(result.path)) continue;
      // Lines of a file type the agent may not read are not shown, even when the search engine scanned it.
      const readable = READ_EXTENSIONS.has(extensionOf(result.path));
      const matches = readable
        ? result.matches.slice(0, MATCHES_PER_NOTE).map((match) => ({ line: match.line + 1, text: match.text }))
        : [];
      if (!result.nameMatch && matches.length === 0) continue;
      hits.push({ path: result.path, name_match: result.nameMatch, matches, rank: readable ? result.matches.length : 0 });
    }
    // Name matches first, then by number of matching lines.
    hits.sort((a, b) => Number(b.name_match) - Number(a.name_match) || b.rank - a.rank || (a.path < b.path ? -1 : 1));
  } else if (scope === 'path') {
    await ctx.index.ready();
    const needle = query.toLowerCase();
    hits = [];
    for (const entry of await ctx.vault.tree()) {
      if (entry.type !== 'file' || !inScope(entry.path)) continue;
      const base = baseNameWithoutExtension(entry.path).toLowerCase();
      const aliases = ctx.index.get(entry.path)?.aliases ?? [];
      let rank = -1;
      if (base === needle) rank = 0;
      else if (aliases.some((alias) => alias.toLowerCase() === needle)) rank = 1;
      else if (base.includes(needle)) rank = 2;
      else if (aliases.some((alias) => alias.toLowerCase().includes(needle))) rank = 3;
      else if (entry.path.toLowerCase().includes(needle)) rank = 4;
      if (rank >= 0) hits.push({ path: entry.path, name_match: true, matches: [], rank });
    }
    hits.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  } else {
    await ctx.index.ready();
    const tag = query.replace(/^#+/, '').toLowerCase();
    if (tag === '') throw new ToolFailure('query must name a tag.');
    hits = [];
    for (const note of ctx.index.notes()) {
      if (!inScope(note.path)) continue;
      const carries = note.tags.some((candidate) => {
        const name = candidate.replace(/^#/, '').toLowerCase();
        return name === tag || name.startsWith(tag + '/');
      });
      if (carries) hits.push({ path: note.path, name_match: false, matches: [], rank: 0 });
    }
    hits.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  const results: Array<Omit<Hit, 'rank'>> = [];
  let index = 0;
  while (results.length < limit && index < hits.length) {
    const hit = hits[index++];
    if (hit && (await ctx.paths.isVisible(hit.path))) {
      results.push({ path: hit.path, name_match: hit.name_match, matches: hit.matches });
    }
  }
  let truncated = index < hits.length || sourceTruncated;
  let content = JSON.stringify({ results, truncated });
  while (content.length > MAX_TOOL_RESULT_CHARS && results.length > 1) {
    results.length = Math.max(1, Math.floor(results.length * 0.8));
    truncated = true;
    content = JSON.stringify({ results, truncated });
  }
  const shown = query.length > 60 ? query.slice(0, 60) + '…' : query;
  const what = scope === 'tag' ? `tag #${shown.replace(/^#+/, '')}` : scope === 'path' ? `names for "${shown}"` : `"${shown}"`;
  const count = `${results.length} ${results.length === 1 ? 'note' : 'notes'}${truncated ? ', more available' : ''}`;
  return { kind: 'output', content, summary: `Searched ${what} (${count})` };
}
