import type { Change, ChangeFile } from '../../../shared/agent/protocol.ts';
import type { VaultFs } from '../../vault/vault-fs.ts';
import { sha256, type PlannedFile } from '../changes.ts';
import { ToolFailure } from '../errors.ts';
import type { VaultIndex } from '../vault-index.ts';
import { MAX_FILE_BYTES, type AgentPaths } from './paths.ts';

/** Tool results are capped at this many characters; a cut result says so in its `truncated` field. */
export const MAX_TOOL_RESULT_CHARS = 80_000;
/** Text returned by one `read_note` call. */
export const MAX_READ_CHARS = 60_000;

export const STALE_MESSAGE = 'The file changed since it was read. Read it again and retry.';

export interface ToolContext {
  vault: VaultFs;
  paths: AgentPaths;
  index: VaultIndex;
  /** Hash of each note as the model last saw it in this session. */
  readHashes: Map<string, string>;
  /** The user's local time for this turn, as the client reported it (ISO 8601 with offset). */
  localTime: string;
  signal: AbortSignal;
}

/** A finished read-only call. `content` goes to the model; `summary` is the one-line chip text. */
export interface ToolOutput {
  kind: 'output';
  content: string;
  summary: string;
}

/** A write the tool planned. Nothing is on disk yet: the change gate decides and applies. */
export interface ToolChange {
  kind: 'change';
  files: PlannedFile[];
  /** One line for the diff card and the chip, once the diff is known. */
  summary(files: ChangeFile[]): string;
  /** The JSON the model gets when the change was applied. */
  result(changeId: string): Record<string, unknown>;
}

export type ToolOutcome = ToolOutput | ToolChange;

export function output(value: unknown, summary: string): ToolOutput {
  return { kind: 'output', content: JSON.stringify(value), summary };
}

export interface TextFile {
  path: string;
  text: string;
  bytes: Buffer;
  mtime: number;
}

/** Read a file as UTF-8 text, or fail with a sentence the model can act on. */
export async function readTextFile(ctx: ToolContext, vaultPath: string): Promise<TextFile> {
  const stat = await ctx.vault.stat(vaultPath);
  if (!stat) throw new ToolFailure(`${vaultPath} does not exist.`);
  if (stat.type !== 'file') throw new ToolFailure(`${vaultPath} is a folder, not a file.`);
  if (stat.size > MAX_FILE_BYTES) {
    throw new ToolFailure(`${vaultPath} is larger than 1 MiB, which is more than the agent reads or edits.`);
  }
  const bytes = await ctx.vault.read(vaultPath);
  let text: string;
  try {
    // `fatal`: a file that is not valid UTF-8 would be damaged by a decode and re-encode round trip.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ToolFailure(`${vaultPath} is not UTF-8 text.`);
  }
  return { path: vaultPath, text, bytes, mtime: stat.mtime };
}

/** The file changed since the model last read it in this session. Unknown (never read) is not stale. */
export function changedSinceRead(ctx: ToolContext, file: TextFile): boolean {
  const seen = ctx.readHashes.get(file.path);
  return seen !== undefined && seen !== sha256(file.bytes);
}

export function checkContentSize(content: string, vaultPath: string): void {
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new ToolFailure(`The new content of ${vaultPath} is larger than 1 MiB, which is more than the agent writes.`);
  }
}

export function countLines(text: string): number {
  if (text === '') return 0;
  const count = text.split('\n').length;
  return text.endsWith('\n') ? count - 1 : count;
}

export function isInFolder(vaultPath: string, folder: string, recursive: boolean): boolean {
  if (folder === '') return recursive || !vaultPath.includes('/');
  if (!vaultPath.startsWith(folder + '/')) return false;
  return recursive || !vaultPath.slice(folder.length + 1).includes('/');
}

export function baseNameWithoutExtension(vaultPath: string): string {
  const name = vaultPath.slice(vaultPath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function changeSummary(verb: string, vaultPath: string, files: ChangeFile[]): string {
  const file = files.find((candidate) => candidate.path === vaultPath && candidate.op !== 'move') ?? files[0];
  return `${verb} ${vaultPath} (+${file?.added ?? 0} −${file?.removed ?? 0})`;
}

/**
 * Bring a reader's memory of what it last saw up to date after its own change was applied: after a
 * write it knows the file's new state, and after a move its knowledge moves along. Notes whose
 * links a move rewrote are left as they were, because the reader has not seen their new text.
 */
export function rememberWrites(readHashes: Map<string, string>, tool: string, change: Change): void {
  for (const file of change.files) {
    if (file.op === 'move' && file.fromPath !== undefined) {
      for (const [known, hash] of [...readHashes]) {
        if (known === file.fromPath || known.startsWith(file.fromPath + '/')) {
          readHashes.delete(known);
          readHashes.set(file.path + known.slice(file.fromPath.length), hash);
        }
      }
    } else if (tool !== 'move_path' && file.newHash !== null) {
      readHashes.set(file.path, file.newHash);
    }
  }
}
