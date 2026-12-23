// Path rules of the vault (vault-format §2.1, §2.3, §2.4). Vault paths have no leading slash; the
// root folder is `/` in the vault and the empty string on the server.
import { normalizePath } from '../base/util';

export const ROOT_PATH = '/';

/** Characters no path segment may contain on any platform (vault-format §2.3). */
const FORBIDDEN_CHARS = '\\/:';

/** Vault path as the server wants it: normalised, the root as `''`. */
export function toServerPath(path: string): string {
  const normalized = normalizePath(path);
  return normalized === ROOT_PATH ? '' : normalized;
}

/** Folder part of a vault path; `/` for a root-level entry. */
export function parentPath(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash <= 0 ? ROOT_PATH : path.slice(0, slash);
}

/** Last segment of a vault path. */
export function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function joinPath(folder: string, name: string): string {
  return folder === ROOT_PATH || folder === '' ? name : `${folder}/${name}`;
}

/**
 * `extension` is the text after the last dot of the name, lower-cased, and `''` when there is no dot,
 * the dot is the first character, or the dot is the last one; `basename` is the name without it.
 */
export function splitName(name: string): { basename: string; extension: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return { basename: name, extension: '' };
  return { basename: name.slice(0, dot), extension: name.slice(dot + 1).toLowerCase() };
}

/** A path is outside the vault tree when any segment starts with a dot. */
export function isHiddenPath(path: string): boolean {
  return path.startsWith('.') || path.includes('/.');
}

/** True when `path` is `folder` itself or lies inside it. */
export function isWithin(path: string, folder: string): boolean {
  if (folder === ROOT_PATH || folder === '') return true;
  return path === folder || path.startsWith(folder + '/');
}

/**
 * The plugin-facing name check: only the characters that are forbidden everywhere. Throws the
 * reference's errors; returns nothing when the path is acceptable.
 */
export function checkPath(path: string): void {
  for (const segment of path.split('/')) {
    if (segment === '..') throw new Error(`Path "${path}" is outside the vault.`);
    for (const char of FORBIDDEN_CHARS) {
      if (segment.includes(char)) {
        throw new Error(`File name cannot contain any of the following characters: ${FORBIDDEN_CHARS.split('').join(' ')}`);
      }
    }
  }
}

/** Removes a leading byte-order mark; text handed to plugins never carries one. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

const encoder = new TextEncoder();

/** Size in bytes of `text` once written as UTF-8. */
export function byteLength(text: string): number {
  return encoder.encode(text).length;
}
