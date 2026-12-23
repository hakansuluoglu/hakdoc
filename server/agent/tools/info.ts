import { ToolFailure } from '../errors.ts';
import { indexNote } from '../vault-index.ts';
import { MAX_TOOL_RESULT_CHARS, type ToolContext, type ToolOutput } from './common.ts';
import { extensionOf } from './paths.ts';

const MAX_BACKLINKS = 100;
const CONTEXT_LINE_CHARS = 300;

type Section = 'frontmatter' | 'outline' | 'links' | 'backlinks';

export async function getNoteInfo(ctx: ToolContext, input: { path: string; include?: Section[] }): Promise<ToolOutput> {
  const vaultPath = await ctx.paths.resolve(input.path, 'any');
  if (extensionOf(vaultPath) !== 'md') throw new ToolFailure(`${vaultPath} is not a Markdown note; only notes have this information.`);
  const stat = await ctx.vault.stat(vaultPath);
  if (!stat || stat.type !== 'file') throw new ToolFailure(`${vaultPath} does not exist.`);
  await ctx.index.ready();
  let note = ctx.index.get(vaultPath);
  if (!note || note.mtime !== stat.mtime || note.size !== stat.size) {
    // The watcher has not caught up with a change yet: read this one note now.
    const text = (await ctx.vault.read(vaultPath)).toString('utf8');
    ctx.index.noteWritten(vaultPath, text, stat.mtime, stat.size);
    note = ctx.index.get(vaultPath) ?? indexNote(vaultPath, text, stat.mtime, stat.size);
  }
  const include = new Set<Section>(input.include && input.include.length > 0 ? input.include : ['frontmatter', 'outline', 'links', 'backlinks']);
  const result: Record<string, unknown> = { path: vaultPath, mtime: stat.mtime };

  if (include.has('frontmatter')) {
    result.frontmatter = note.frontmatter ?? {};
    result.tags = note.tags;
  }
  if (include.has('outline')) result.outline = note.headings;
  if (include.has('links')) {
    const links: Array<{ target: string; resolved_path: string | null; line: number; embed: boolean }> = [];
    for (const link of note.links) {
      const resolved = ctx.index.resolve(link.target, vaultPath);
      // A link to a hidden or excluded note is reported as unresolved: such notes do not exist for the agent.
      const visible = resolved !== null && (await ctx.paths.isVisible(resolved));
      links.push({ target: link.target + link.subpath, resolved_path: visible ? resolved : null, line: link.line, embed: link.embed });
    }
    result.links = links;
  }
  if (include.has('backlinks')) {
    const backlinks: Array<{ path: string; line: number; text: string }> = [];
    let truncated = false;
    const visibleSource = new Map<string, boolean>();
    const sourceLines = new Map<string, string[]>();
    for (const backlink of ctx.index.backlinks(vaultPath)) {
      let visible = visibleSource.get(backlink.path);
      if (visible === undefined) {
        visible = await ctx.paths.isVisible(backlink.path);
        visibleSource.set(backlink.path, visible);
      }
      if (!visible) continue;
      if (backlinks.length >= MAX_BACKLINKS) {
        truncated = true;
        break;
      }
      let lines = sourceLines.get(backlink.path);
      if (!lines) {
        lines = await ctx.vault
          .read(backlink.path)
          .then((bytes) => bytes.toString('utf8').split('\n'))
          .catch(() => []);
        sourceLines.set(backlink.path, lines);
      }
      const text = (lines[backlink.line - 1] ?? '').trim();
      backlinks.push({ path: backlink.path, line: backlink.line, text: text.length > CONTEXT_LINE_CHARS ? text.slice(0, CONTEXT_LINE_CHARS) + '…' : text });
    }
    result.backlinks = backlinks;
    result.backlinks_truncated = truncated;
  }

  let content = JSON.stringify(result);
  // A note with very many links or headings: shorten the longest list until the result fits, and say so.
  while (content.length > MAX_TOOL_RESULT_CHARS) {
    const lists = (['backlinks', 'links', 'outline'] as const).filter((key) => Array.isArray(result[key]) && (result[key] as unknown[]).length > 1);
    const longest = lists.sort((a, b) => JSON.stringify(result[b]).length - JSON.stringify(result[a]).length)[0];
    if (!longest) {
      result.frontmatter = {};
      result.truncated = true;
      content = JSON.stringify(result);
      break;
    }
    const list = result[longest] as unknown[];
    list.length = Math.floor(list.length / 2);
    result.truncated = true;
    if (longest === 'backlinks') result.backlinks_truncated = true;
    content = JSON.stringify(result);
  }
  return { kind: 'output', content, summary: `Looked up ${vaultPath}` };
}
