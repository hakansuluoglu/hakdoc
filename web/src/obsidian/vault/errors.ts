// Error objects of the vault layer. Every rejected adapter or vault call carries a `code`
// (plugin-loader §4.7: `Plugin.loadData` tests for `"ENOENT"`), mapped from the server's `ApiError`.
import type { Stat } from '../../server/api';
import type * as I from './internal';

/** Codes that mean "the server could not be reached", as opposed to "the server said no". */
export const OFFLINE_CODE = 'EOFFLINE';
export const CONFLICT_CODE = 'ECONFLICT';

/** An error with a file-system style `code`, the shape plugins expect from Node's `fs`. */
export class AdapterFailure extends Error implements I.AdapterError {
  code: string;
  /** Vault path the failing call was about, when known. */
  path?: string;
  /** Extra data the server sent with the error (`ECONFLICT` carries `{ stat }`). */
  details?: unknown;

  constructor(code: string, message: string, path?: string, details?: unknown) {
    super(message);
    this.name = 'Error';
    this.code = code;
    if (path !== undefined) this.path = path;
    if (details !== undefined) this.details = details;
  }
}

/**
 * A write was refused because the file on the server is not the one the caller's content was based
 * on. Nothing was written. The vault has already refreshed `file.stat` to the server's state, so a
 * caller that decides to keep its own content can simply write again.
 */
export class VaultConflictError extends AdapterFailure implements I.VaultConflict {
  /** Server-side state of the file now; `null` when it no longer exists. */
  stat: Stat | null;
  /** The modification time the refused write was based on (`0` = "must not exist"). */
  baseMtime: number;

  constructor(path: string, baseMtime: number, stat: Stat | null) {
    super(CONFLICT_CODE, `File changed on the server since it was read: ${path}`, path, { stat });
    this.stat = stat;
    this.baseMtime = baseMtime;
  }
}

const NODE_MESSAGES: Record<string, string> = {
  ENOENT: 'no such file or directory',
  EEXIST: 'file already exists',
  EISDIR: 'illegal operation on a directory',
  ENOTDIR: 'not a directory',
  ENOTEMPTY: 'directory not empty',
  EACCES: 'permission denied',
};

/** An error in the form Node's `fs` gives it: `ENOENT: no such file or directory, open 'a/b.md'`. */
export function fsError(code: string, operation: string, path: string): AdapterFailure {
  return new AdapterFailure(code, `${code}: ${NODE_MESSAGES[code] ?? 'operation failed'}, ${operation} '${path}'`, path);
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

export function isOffline(error: unknown): boolean {
  return codeOf(error) === OFFLINE_CODE;
}

export function isConflict(error: unknown): boolean {
  return codeOf(error) === CONFLICT_CODE;
}

export function isNotFound(error: unknown): boolean {
  return codeOf(error) === 'ENOENT';
}

/** The server's current stat carried by an `ECONFLICT` error; `undefined` when the error has none. */
export function conflictStat(error: unknown): Stat | null | undefined {
  const details = (error as { details?: { stat?: Stat | null } } | null | undefined)?.details;
  return details && 'stat' in details ? (details.stat ?? null) : undefined;
}

/** Turns whatever a `ServerApi` call rejected with into an {@link AdapterFailure} for `path`. */
export function toAdapterError(error: unknown, operation: string, path: string): AdapterFailure {
  if (error instanceof AdapterFailure) return error;
  const code = codeOf(error) ?? 'EIO';
  const details = (error as { details?: unknown } | null | undefined)?.details;
  if (code in NODE_MESSAGES) {
    const failure = fsError(code, operation, path);
    if (details !== undefined) failure.details = details;
    return failure;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new AdapterFailure(code, `${code}: ${message}, ${operation} '${path}'`, path, details);
}
