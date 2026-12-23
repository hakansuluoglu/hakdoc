import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { structuredPatch } from 'diff';
import type { Change, ChangeContents, ChangeFile, ChangeStatus, UndoConflict, UndoResult } from '../../shared/agent/protocol.ts';
import { VaultError } from '../vault/paths.ts';
import type { VaultFs } from '../vault/vault-fs.ts';
import type { VaultWatcher } from '../vault/watcher.ts';
import type { VaultIndex } from './vault-index.ts';

const MAX_DIFF_CHARS = 200_000;
const DIFF_TIMEOUT_MS = 3_000;

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function newId(prefix: string): string {
  return prefix + randomBytes(9).toString('base64url');
}

/** One file of a change as a tool planned it, before anything is on disk. */
export interface PlannedFile {
  op: 'create' | 'modify' | 'move';
  /** Destination for a move. */
  path: string;
  fromPath?: string;
  /** For a move: whether a folder is moved (a folder has no content hash). */
  folder?: boolean;
  /**
   * Where the base content is read before this change's own moves run. Set for a note that the
   * same change both moves (through a move entry) and rewrites.
   */
  basePath?: string;
  /** Bytes on disk when the change was planned; `null` when the file must not exist. */
  before: Buffer | null;
  beforeMtime: number;
  /** New content; `null` for a pure move. */
  after: string | null;
}

/** What `changes/<id>.json` holds: the public record plus full before and after text per file. */
interface StoredChange extends ChangeContents {
  basePaths: Array<string | null>;
  folders: boolean[];
}

interface ManifestEntry {
  kind: 'write' | 'move';
  /** Where the content was before this operation. */
  path: string;
  /** False: the operation created the file. */
  existed: boolean;
  /** `<n>.bin` with the bytes before the operation, when it overwrote something. */
  blob?: string;
  /** `null`: the file did not exist before. */
  beforeHash: string | null;
  /** Where the content is after the operation (differs from `path` for a move). */
  afterPath: string;
  /** `null`: the file does not exist after (an undone creation), or a moved folder. */
  afterHash: string | null;
  folder?: boolean;
}

/**
 * `snapshots/<turnId>/manifest.json`: the file operations of a turn in the order they happened, each
 * with what is needed to invert it. Undo walks it backwards. Consecutive writes to one path are kept
 * as one entry (the first write's snapshot wins), so undo returns to the state before the turn.
 */
interface SnapshotManifest {
  turnId: string;
  sessionId: string;
  entries: ManifestEntry[];
  nextBlob: number;
}

export type ApplyOutcome = { status: 'applied' } | { status: 'stale' | 'failed'; error: string };

function splitLines(text: string): number {
  if (text === '') return 0;
  const count = text.split('\n').length;
  return text.endsWith('\n') ? count - 1 : count;
}

/** Unified diff with 3 lines of context, plus line counts. Bounded in time and size. */
export function diffText(oldPath: string, newPath: string, before: string, after: string): Pick<ChangeFile, 'diff' | 'added' | 'removed' | 'diffTruncated'> {
  const patch = structuredPatch(oldPath, newPath, before, after, undefined, undefined, { context: 3, timeout: DIFF_TIMEOUT_MS });
  if (!patch) {
    // Too different to diff in reasonable time: report the sizes and let the full-file view show it.
    return { diff: '', added: splitLines(after), removed: splitLines(before), diffTruncated: true };
  }
  let added = 0;
  let removed = 0;
  const lines = [`--- ${oldPath}`, `+++ ${newPath}`];
  for (const hunk of patch.hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) removed++;
      lines.push(line);
    }
  }
  if (patch.hunks.length === 0) return { diff: '', added: 0, removed: 0, diffTruncated: false };
  let diff = lines.join('\n') + '\n';
  let diffTruncated = false;
  if (diff.length > MAX_DIFF_CHARS) {
    diff = diff.slice(0, diff.lastIndexOf('\n', MAX_DIFF_CHARS) + 1);
    diffTruncated = true;
  }
  return { diff, added, removed, diffTruncated };
}

function isUnder(candidate: string, ancestor: string): boolean {
  return candidate === ancestor || candidate.startsWith(ancestor + '/');
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(temp, file);
}

/**
 * The change gate's storage and mechanics: change records, the stale-base check, snapshots, applying
 * and undoing. Deciding whether a change may be applied (ask or auto mode) is the caller's job; this
 * class only ever writes what it is told to apply, and always through `VaultFs`.
 */
export class ChangeStore {
  private readonly changesDir: string;
  private readonly snapshotsDir: string;
  private readonly vault: VaultFs;
  private readonly watcher: VaultWatcher;
  private readonly index: VaultIndex;
  private readonly manifests = new Map<string, SnapshotManifest>();

  constructor(agentDir: string, vault: VaultFs, watcher: VaultWatcher, index: VaultIndex) {
    this.changesDir = path.join(agentDir, 'changes');
    this.snapshotsDir = path.join(agentDir, 'snapshots');
    this.vault = vault;
    this.watcher = watcher;
    this.index = index;
  }

  // ---------------------------------------------------------------- records

  /** Step 1 of the gate: record what would change, with its diff. Nothing touches the vault. */
  async propose(input: {
    sessionId: string;
    turnId: string;
    callId: string;
    tool: string;
    /** One line for the diff card, written once the diff is known. */
    summary: (files: ChangeFile[]) => string;
    files: PlannedFile[];
  }): Promise<Change> {
    const files: ChangeFile[] = [];
    const contents: StoredChange['files'] = [];
    for (const file of input.files) {
      const beforeText = file.before === null ? null : file.before.toString('utf8');
      const pureMove = file.op === 'move';
      const diff =
        pureMove || file.after === null
          ? { diff: '', added: 0, removed: 0, diffTruncated: false }
          : diffText(file.basePath ?? file.path, file.path, beforeText ?? '', file.after);
      files.push({
        op: file.op,
        path: file.path,
        ...(file.fromPath === undefined ? {} : { fromPath: file.fromPath }),
        baseHash: file.before === null ? null : sha256(file.before),
        baseMtime: file.before === null ? 0 : file.beforeMtime,
        newHash: file.after === null ? null : sha256(file.after),
        ...diff,
      });
      contents.push({ path: file.path, before: pureMove ? null : beforeText, after: file.after });
    }
    const change: Change = {
      id: newId('c_'),
      sessionId: input.sessionId,
      turnId: input.turnId,
      callId: input.callId,
      tool: input.tool,
      status: 'pending',
      summary: input.summary(files),
      files,
      createdAt: Date.now(),
    };
    const stored: StoredChange = {
      change,
      files: contents,
      basePaths: input.files.map((file) => file.basePath ?? null),
      folders: input.files.map((file) => file.folder === true),
    };
    await writeJsonAtomic(this.changeFile(change.id), stored);
    return change;
  }

  async get(id: string): Promise<ChangeContents | null> {
    const stored = await this.read(id);
    return stored ? { change: stored.change, files: stored.files } : null;
  }

  async setStatus(id: string, status: ChangeStatus, extra: { note?: string; error?: string } = {}): Promise<Change | null> {
    const stored = await this.read(id);
    if (!stored) return null;
    stored.change.status = status;
    if (status !== 'pending' && stored.change.decidedAt === undefined) stored.change.decidedAt = Date.now();
    if (extra.note) stored.change.note = extra.note;
    if (extra.error) stored.change.error = extra.error;
    await writeJsonAtomic(this.changeFile(id), stored);
    return stored.change;
  }

  /** Removes the change records and snapshots of the given turns (session deleted, or retention). */
  async discard(turnIds: readonly string[], changeIds: readonly string[]): Promise<void> {
    for (const id of changeIds) await fs.rm(this.changeFile(id), { force: true });
    for (const turnId of turnIds) {
      this.manifests.delete(turnId);
      await fs.rm(this.snapshotDir(turnId), { recursive: true, force: true });
    }
  }

  /** Whether the turn has file operations an undo could still revert. */
  async hasSnapshot(turnId: string): Promise<boolean> {
    const manifest = await this.loadManifest(turnId);
    return manifest !== null && manifest.entries.length > 0;
  }

  // ------------------------------------------------------------------ apply

  /**
   * Step 3 of the gate. Every file is checked against the base it was planned on before anything is
   * written; then each operation is snapshotted, announced to the watcher and carried out. A failure
   * part-way rolls back what this change already did.
   */
  async apply(id: string, origin: string): Promise<ApplyOutcome> {
    const stored = await this.read(id);
    if (!stored) return { status: 'failed', error: 'change record is missing' };
    const { change } = stored;
    const observedMtime: number[] = [];

    for (const [i, file] of change.files.entries()) {
      const stale = await this.checkBase(file, stored.basePaths[i] ?? null, stored.folders[i] === true);
      if (typeof stale === 'string') {
        await this.setStatus(id, 'stale', { error: stale });
        return { status: 'stale', error: stale };
      }
      observedMtime.push(stale.mtime);
    }

    const manifest = await this.openManifest(change.turnId, change.sessionId);
    // What this change has done so far, so a failure part-way can put everything back.
    const journal: Array<{ undoDisk: () => Promise<void>; undoRecord: () => void }> = [];
    let failedPath = change.files[0]?.path ?? '';
    try {
      for (const [i, file] of change.files.entries()) {
        failedPath = file.path;
        if (file.op === 'move') {
          const from = file.fromPath ?? '';
          const entry: ManifestEntry = {
            kind: 'move',
            path: from,
            existed: true,
            beforeHash: file.baseHash,
            afterPath: file.path,
            afterHash: file.baseHash,
            ...(stored.folders[i] ? { folder: true } : {}),
          };
          manifest.entries.push(entry);
          await this.saveManifest(manifest);
          const undoRecord = (): void => {
            manifest.entries = manifest.entries.filter((candidate) => candidate !== entry);
          };
          this.watcher.expect(from, origin);
          this.watcher.expect(file.path, origin);
          try {
            await this.vault.rename(from, file.path);
          } catch (error) {
            undoRecord();
            throw error;
          }
          this.index.pathMoved(from, file.path);
          journal.push({
            undoRecord,
            undoDisk: async () => {
              this.watcher.expect(file.path, origin);
              this.watcher.expect(from, origin);
              await this.vault.rename(file.path, from);
              this.index.pathMoved(file.path, from);
            },
          });
          continue;
        }
        const after = stored.files[i]?.after ?? '';
        const before = file.baseHash === null ? null : await this.vault.read(file.path);
        const record = await this.recordWrite(manifest, file.path, before, file.newHash);
        this.watcher.expect(file.path, origin);
        let stat;
        try {
          stat = await this.vault.write(file.path, after, { ifMtime: observedMtime[i] ?? 0 });
        } catch (error) {
          record.undoRecord();
          throw error;
        }
        this.index.noteWritten(file.path, after, stat.mtime, stat.size);
        journal.push({
          undoRecord: record.undoRecord,
          undoDisk: async () => {
            this.watcher.expect(file.path, origin);
            if (before === null) {
              this.watcher.expect('.trash', origin);
              await this.vault.trash(file.path);
              this.index.pathRemoved(file.path);
            } else {
              const restored = await this.vault.write(file.path, before);
              this.index.noteWritten(file.path, before.toString('utf8'), restored.mtime, restored.size);
            }
          },
        });
      }
    } catch (error) {
      for (const step of journal.reverse()) {
        try {
          await step.undoDisk();
          step.undoRecord();
        } catch {
          // Could not put this one back: its manifest entry stays, so "undo turn" can still try.
        }
      }
      await this.saveManifest(manifest);
      if (error instanceof VaultError && error.code === 'ECONFLICT') {
        const message = 'The file changed since it was read.';
        await this.setStatus(id, 'stale', { error: message });
        return { status: 'stale', error: message };
      }
      const code = error instanceof VaultError ? error.code : ((error as NodeJS.ErrnoException).code ?? 'EIO');
      const message = `Could not write ${failedPath}: ${code}`;
      await this.setStatus(id, 'failed', { error: message });
      return { status: 'failed', error: message };
    }
    await this.setStatus(id, 'applied');
    return { status: 'applied' };
  }

  /** The stale-base check for one file. Returns the reason, or the mtime to write against. */
  private async checkBase(file: ChangeFile, basePath: string | null, folder: boolean): Promise<string | { mtime: number }> {
    if (file.op === 'move') {
      const from = file.fromPath ?? '';
      const source = await this.vault.stat(from);
      if (!source) return `${from} no longer exists.`;
      if ((source.type === 'folder') !== folder) return `${from} is no longer the same kind of entry.`;
      const caseOnly = from.toLowerCase() === file.path.toLowerCase();
      if (!caseOnly && (await this.vault.stat(file.path))) return `${file.path} already exists.`;
      if (!folder && file.baseHash !== null && sha256(await this.vault.read(from)) !== file.baseHash) {
        return `${from} changed since it was read.`;
      }
      return { mtime: source.mtime };
    }
    const readPath = basePath ?? file.path;
    const stat = await this.vault.stat(readPath);
    if (file.baseHash === null) {
      return stat ? `${readPath} now exists.` : { mtime: 0 };
    }
    if (!stat || stat.type !== 'file') return `${readPath} no longer exists.`;
    if (sha256(await this.vault.read(readPath)) !== file.baseHash) return `${readPath} changed since it was read.`;
    return { mtime: stat.mtime };
  }

  // -------------------------------------------------------------- snapshots

  /**
   * Write-ahead record of one file write: the bytes before it are saved and the manifest is on disk
   * before the vault is touched, so a crash between the two can still be undone.
   */
  private async recordWrite(
    manifest: SnapshotManifest,
    vaultPath: string,
    before: Buffer | null,
    afterHash: string | null,
  ): Promise<{ entry: ManifestEntry; undoRecord: () => void }> {
    // First write wins: a later write to the same path only moves the entry's "after" state,
    // unless a move touched that path in between (then the entry describes another location).
    for (let i = manifest.entries.length - 1; i >= 0; i--) {
      const entry = manifest.entries[i];
      if (!entry) continue;
      if (entry.kind === 'move' && (isUnder(vaultPath, entry.path) || isUnder(vaultPath, entry.afterPath))) break;
      if (entry.kind === 'write' && entry.afterPath === vaultPath) {
        const previousAfterHash = entry.afterHash;
        entry.afterHash = afterHash;
        await this.saveManifest(manifest);
        return {
          entry,
          undoRecord: () => {
            entry.afterHash = previousAfterHash;
          },
        };
      }
    }
    const entry: ManifestEntry = {
      kind: 'write',
      path: vaultPath,
      existed: before !== null,
      beforeHash: before === null ? null : sha256(before),
      afterPath: vaultPath,
      afterHash,
    };
    if (before !== null) {
      entry.blob = `${manifest.nextBlob++}.bin`;
      await fs.writeFile(path.join(this.snapshotDir(manifest.turnId), entry.blob), before, { mode: 0o600 });
    }
    manifest.entries.push(entry);
    await this.saveManifest(manifest);
    return {
      entry,
      undoRecord: () => {
        manifest.entries = manifest.entries.filter((candidate) => candidate !== entry);
      },
    };
  }

  /**
   * Invert one operation. Returns the conflict that stopped it, `'restored'` when the vault was
   * changed, or `'unchanged'` when the file already is in its "before" state.
   */
  private async invert(turnId: string, entry: ManifestEntry, force: boolean, origin: string): Promise<UndoConflict | 'restored' | 'unchanged'> {
    if (entry.kind === 'move') {
      const caseOnly = entry.path.toLowerCase() === entry.afterPath.toLowerCase();
      const atDestination = await this.vault.stat(entry.afterPath);
      const atSource = caseOnly ? null : await this.vault.stat(entry.path);
      if (!atDestination) return atSource ? 'unchanged' : { path: entry.afterPath, reason: 'missing' };
      if (atSource) return { path: entry.path, reason: 'exists' };
      this.watcher.expect(entry.afterPath, origin);
      this.watcher.expect(entry.path, origin);
      await this.vault.rename(entry.afterPath, entry.path);
      this.index.pathMoved(entry.afterPath, entry.path);
      return 'restored';
    }
    const current = await this.hashOf(entry.afterPath);
    if (current === entry.beforeHash) return 'unchanged';
    if (current !== entry.afterHash && !force) {
      return { path: entry.afterPath, reason: current === null ? 'missing' : 'modified_since' };
    }
    if (entry.existed && entry.blob) {
      const bytes = await fs.readFile(path.join(this.snapshotDir(turnId), entry.blob));
      this.watcher.expect(entry.path, origin);
      const stat = await this.vault.write(entry.path, bytes);
      this.index.noteWritten(entry.path, bytes.toString('utf8'), stat.mtime, stat.size);
      return 'restored';
    }
    if (current === null) return 'unchanged';
    // The turn created this file: it goes to the vault's trash, never away for good.
    this.watcher.expect(entry.afterPath, origin);
    this.watcher.expect('.trash', origin);
    await this.vault.trash(entry.afterPath);
    this.index.pathRemoved(entry.afterPath);
    return 'restored';
  }

  // ------------------------------------------------------------------- undo

  /** Revert the file operations of a turn, newest first. Conflicts are skipped unless `force`. */
  async undoTurn(turnId: string, force: boolean, origin: string): Promise<UndoResult & { complete: boolean }> {
    const manifest = await this.loadManifest(turnId);
    const result: UndoResult = { restored: [], conflicts: [] };
    if (!manifest) return { ...result, complete: true };
    const remaining: ManifestEntry[] = [];
    for (const entry of [...manifest.entries].reverse()) {
      let outcome: UndoConflict | 'restored' | 'unchanged';
      try {
        outcome = await this.invert(turnId, entry, force, origin);
      } catch (error) {
        const code = error instanceof VaultError ? error.code : '';
        outcome = { path: entry.afterPath, reason: code === 'EEXIST' ? 'exists' : 'modified_since' };
      }
      if (outcome === 'restored') {
        if (!result.restored.includes(entry.path)) result.restored.push(entry.path);
      } else if (outcome !== 'unchanged') {
        result.conflicts.push(outcome);
        remaining.unshift(entry);
      }
    }
    manifest.entries = remaining;
    await this.saveManifest(manifest);
    return { ...result, complete: remaining.length === 0 };
  }

  /**
   * Revert one applied change. Allowed only while each of its files is still exactly as the change
   * left it (or with `force`). The revert is itself recorded in the turn's manifest, so a later
   * undo of the whole turn still ends at the state before the turn.
   */
  async undoChange(id: string, force: boolean, origin: string): Promise<UndoResult & { change: Change | null }> {
    const stored = await this.read(id);
    const result: UndoResult = { restored: [], conflicts: [] };
    if (!stored) return { ...result, change: null };
    const { change } = stored;
    const manifest = await this.openManifest(change.turnId, change.sessionId);

    // Check every file first, so a conflict leaves the change untouched as a whole.
    if (!force) {
      for (const file of change.files) {
        if (file.op === 'move') {
          const from = file.fromPath ?? '';
          const caseOnly = from.toLowerCase() === file.path.toLowerCase();
          if (!(await this.vault.stat(file.path))) result.conflicts.push({ path: file.path, reason: 'missing' });
          else if (!caseOnly && (await this.vault.stat(from))) result.conflicts.push({ path: from, reason: 'exists' });
        } else {
          const current = await this.hashOf(file.path);
          if (current !== file.newHash) {
            result.conflicts.push({ path: file.path, reason: current === null ? 'missing' : 'modified_since' });
          }
        }
      }
      if (result.conflicts.length > 0) return { ...result, change };
    }

    for (const [i, file] of [...change.files.entries()].reverse()) {
      try {
        if (file.op === 'move') {
          const from = file.fromPath ?? '';
          if (!(await this.vault.stat(file.path))) {
            result.conflicts.push({ path: file.path, reason: 'missing' });
            continue;
          }
          const entry: ManifestEntry = {
            kind: 'move',
            path: file.path,
            existed: true,
            beforeHash: file.baseHash,
            afterPath: from,
            afterHash: file.baseHash,
            ...(stored.folders[i] ? { folder: true } : {}),
          };
          manifest.entries.push(entry);
          await this.saveManifest(manifest);
          this.watcher.expect(file.path, origin);
          this.watcher.expect(from, origin);
          try {
            await this.vault.rename(file.path, from);
          } catch (error) {
            manifest.entries = manifest.entries.filter((candidate) => candidate !== entry);
            throw error;
          }
          this.index.pathMoved(file.path, from);
          result.restored.push(from);
          continue;
        }
        const currentBytes = (await this.vault.stat(file.path)) ? await this.vault.read(file.path) : null;
        const before = stored.files[i]?.before ?? null;
        if (file.op === 'create' || before === null) {
          if (currentBytes === null) continue;
          const record = await this.recordWrite(manifest, file.path, currentBytes, null);
          this.watcher.expect(file.path, origin);
          this.watcher.expect('.trash', origin);
          try {
            await this.vault.trash(file.path);
          } catch (error) {
            record.undoRecord();
            throw error;
          }
          this.index.pathRemoved(file.path);
        } else {
          // A rewritten note that the same change moved is restored where it is now; the move
          // entry, handled after it, takes it back to where it was.
          const record = await this.recordWrite(manifest, file.path, currentBytes, sha256(before));
          this.watcher.expect(file.path, origin);
          let stat;
          try {
            stat = await this.vault.write(file.path, before);
          } catch (error) {
            record.undoRecord();
            throw error;
          }
          this.index.noteWritten(file.path, before, stat.mtime, stat.size);
        }
        result.restored.push(file.path);
      } catch (error) {
        const code = error instanceof VaultError ? error.code : '';
        result.conflicts.push({ path: file.path, reason: code === 'EEXIST' ? 'exists' : 'modified_since' });
      }
    }
    await this.saveManifest(manifest);
    const updated = result.conflicts.length === 0 ? await this.setStatus(id, 'undone') : change;
    return { ...result, change: updated };
  }

  // ---------------------------------------------------------------- helpers

  private changeFile(id: string): string {
    if (!/^c_[A-Za-z0-9_-]{6,32}$/.test(id)) throw new VaultError('ENOENT', 'no such change');
    return path.join(this.changesDir, `${id}.json`);
  }

  private snapshotDir(turnId: string): string {
    if (!/^t_[A-Za-z0-9_-]{6,32}$/.test(turnId)) throw new VaultError('ENOENT', 'no such turn');
    return path.join(this.snapshotsDir, turnId);
  }

  private async read(id: string): Promise<StoredChange | null> {
    try {
      return JSON.parse(await fs.readFile(this.changeFile(id), 'utf8')) as StoredChange;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof VaultError) return null;
      throw error;
    }
  }

  private async hashOf(vaultPath: string): Promise<string | null> {
    const stat = await this.vault.stat(vaultPath);
    if (!stat || stat.type !== 'file') return null;
    return sha256(await this.vault.read(vaultPath));
  }

  private async loadManifest(turnId: string): Promise<SnapshotManifest | null> {
    const cached = this.manifests.get(turnId);
    if (cached) return cached;
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(this.snapshotDir(turnId), 'manifest.json'), 'utf8')) as SnapshotManifest;
      this.manifests.set(turnId, manifest);
      return manifest;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof VaultError) return null;
      throw error;
    }
  }

  private async openManifest(turnId: string, sessionId: string): Promise<SnapshotManifest> {
    const existing = await this.loadManifest(turnId);
    if (existing) return existing;
    await fs.mkdir(this.snapshotDir(turnId), { recursive: true, mode: 0o700 });
    const manifest: SnapshotManifest = { turnId, sessionId, entries: [], nextBlob: 0 };
    this.manifests.set(turnId, manifest);
    return manifest;
  }

  private async saveManifest(manifest: SnapshotManifest): Promise<void> {
    await writeJsonAtomic(path.join(this.snapshotDir(manifest.turnId), 'manifest.json'), manifest);
  }
}
