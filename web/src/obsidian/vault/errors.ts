// Error objects of the vault layer. Every rejected adapter or vault call carries a `code`
// (plugin-loader §4.7: `Plugin.loadData` tests for `"ENOENT"`), mapped from the server's `ApiError`.
import { ApiError } from '../../server/api';
import type { ApiErrorCode, Stat } from '../../server/api';
import type * as I from './internal';

/** Codes that mean "the server could not be reached", as opposed to "the server said no". */
export const OFFLINE_CODE = 'EOFFLINE';
export const CONFLICT_CODE = 'ECONFLICT';

/**
 * An error with a file-system style `code`, the shape plugins expect from Node's `fs`. It is also an
 * `ApiError`, so host code written against design/server-api.md (`instanceof ApiError`,
 * `error.details.stat`) recognises it without knowing this class.
 */
export class AdapterFailure extends ApiError implements I.AdapterError {
  /** Vault path the failing call was about, when known. */
  path?: string;

  constructor(code: string, message: string, path?: string, details?: unknown, status: number = 0) {
    super(code as ApiErrorCode, message, status, details);
    if (path !== undefined) this.path = path;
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
    super(CONFLICT_CODE, `File changed on the server since it was read: ${path}`, path, { stat }, 409);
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
  return new AdapterFailure(code, `${code}: ${NODE_MESSAGES[code] ?? 'operation failed'}, ${operation} '${path}'`, path, undefined, code === 'ENOENT' ? 404 : 409);
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * True when the request did not get a usable answer: the server could not be reached, did not
 * answer in time, or something in between answered for it (a proxy's 502 while the server restarts,
 * a 500). In all of these a write may or may not have been applied, and trying again later is right.
 */
export function isOffline(error: unknown): boolean {
  if (codeOf(error) === OFFLINE_CODE) return true;
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return typeof status === 'number' && status >= 500;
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
  const status = Number((error as { status?: unknown } | null | undefined)?.status) || 0;
  const reason = code in NODE_MESSAGES ? NODE_MESSAGES[code] : error instanceof Error ? error.message : String(error);
  return new AdapterFailure(code, `${code}: ${reason}, ${operation} '${path}'`, path, details, status);
}
