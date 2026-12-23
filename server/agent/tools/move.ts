import { extractMetadata, rewriteLinksForRename, type LinkFormat } from '../../../shared/markdown/index.ts';
import type { PlannedFile } from '../changes.ts';
import { ToolFailure } from '../errors.ts';
import type { ToolChange, ToolContext } from './common.ts';
import { extensionOf, WRITE_EXTENSIONS } from './paths.ts';

async function linkFormat(ctx: ToolContext): Promise<LinkFormat> {
  try {
    const app = JSON.parse((await ctx.vault.read('.obsidian/app.json')).toString('utf8')) as { newLinkFormat?: unknown };
    if (app.newLinkFormat === 'relative' || app.newLinkFormat === 'absolute') return app.newLinkFormat;
  } catch {
    // No config file: the default applies.
  }
  return 'shortest';
}

/**
 * Move or rename a note or folder, and rewrite the links that the move would break, all as one
 * change. Links are rewritten by the same code the client uses, so both agree on the edge cases.
 */
export async function movePath(ctx: ToolContext, input: { from: string; to: string }): Promise<ToolChange> {
  const from = await ctx.paths.resolve(input.from, 'any', 'from');
  const to = await ctx.paths.resolve(input.to, 'any', 'to');
  const source = await ctx.vault.stat(from);
  if (!source) throw new ToolFailure(`${from} does not exist.`);
  const isFolder = source.type === 'folder';
  if (from === to) throw new ToolFailure('from and to are the same path.');
  if (to.startsWith(from + '/')) throw new ToolFailure('A folder cannot be moved into itself.');
  if (isFolder) {
    ctx.paths.checkWritableName(to, 'to', { anyExtension: true });
    // Moving the parent of an excluded folder would move notes the agent is not allowed to touch.
    for (const entry of await ctx.vault.tree()) {
      if (entry.path.startsWith(from + '/') && !ctx.paths.isLexicallyVisible(entry.path)) {
        throw new ToolFailure(`${from} contains a folder the user excluded from the agent, so it cannot be moved.`);
      }
    }
  } else {
    // A file keeps its type; changing it is allowed only between the types the agent may write.
    const sameType = extensionOf(to) === extensionOf(from);
    ctx.paths.checkWritableName(to, 'to', { anyExtension: sameType });
    if (!sameType && !WRITE_EXTENSIONS.has(extensionOf(from))) {
      throw new ToolFailure('to must keep the file extension of from.');
    }
  }
  const caseOnly = from.toLowerCase() === to.toLowerCase();
  if (!caseOnly && (await ctx.vault.stat(to))) throw new ToolFailure(`${to} already exists.`);

  await ctx.index.ready();
  const renamed = new Map<string, string>();
  for (const known of ctx.index.resolver.all()) {
    if (known === from) renamed.set(known, to);
    else if (known.startsWith(from + '/')) renamed.set(known, to + known.slice(from.length));
  }
  const before = ctx.index.resolver.clone();
  const after = ctx.index.resolver.clone();
  for (const [oldPath, newPath] of renamed) after.rename(oldPath, newPath);
  const newLinkFormat = await linkFormat(ctx);

  const moveEntry: PlannedFile = isFolder
    ? { op: 'move', path: to, fromPath: from, folder: true, before: null, beforeMtime: source.mtime, after: null }
    : { op: 'move', path: to, fromPath: from, before: await ctx.vault.read(from), beforeMtime: source.mtime, after: null };
  const rewrites: PlannedFile[] = [];
  for (const note of [...ctx.index.notes()]) {
    const moved = renamed.get(note.path);
    // Only notes the move can affect are read: a moved note (its relative links), or a note with a
    // link whose candidates include a moved file.
    const affected =
      moved !== undefined ||
      note.links.some((link) => link.target !== '' && before.candidates(link.target, note.path).some((candidate) => renamed.has(candidate)));
    if (!affected) continue;
    const stat = await ctx.vault.stat(note.path);
    if (!stat || stat.type !== 'file') continue;
    const bytes = await ctx.vault.read(note.path);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      continue;
    }
    let rewritten: string;
    try {
      rewritten = rewriteLinksForRename(text, extractMetadata(text), {
        sourcePath: moved ?? note.path,
        oldSourcePath: note.path,
        before,
        after,
        renamed,
        newLinkFormat,
      });
    } catch {
      continue;
    }
    if (rewritten === text) continue;
    rewrites.push({
      op: 'modify',
      path: moved ?? note.path,
      ...(moved === undefined ? {} : { basePath: note.path }),
      before: bytes,
      beforeMtime: stat.mtime,
      after: rewritten,
    });
  }

  // The model learns which visible notes were updated; for hidden or excluded ones only how many.
  const visible: string[] = [];
  let elsewhere = 0;
  for (const rewrite of rewrites) {
    if (await ctx.paths.isVisible(rewrite.basePath ?? rewrite.path)) visible.push(rewrite.path);
    else elsewhere++;
  }
  return {
    kind: 'change',
    files: [moveEntry, ...rewrites],
    summary: () => `Move ${from} → ${to}${rewrites.length > 0 ? ` (links updated in ${rewrites.length} ${rewrites.length === 1 ? 'note' : 'notes'})` : ''}`,
    result: (changeId) => ({
      status: 'applied',
      from,
      to,
      updated_links_in: visible,
      updated_links_elsewhere: elsewhere,
      change_id: changeId,
    }),
  };
}
