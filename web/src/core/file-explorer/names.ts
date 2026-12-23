// Names typed by the user (vault-format §2.3). One vault is opened from several operating systems,
// so the UI applies the union of their rules; the plugin-facing API stays with the minimum.
import { t } from './strings';

/** Characters no name may contain on at least one platform. */
export const FORBIDDEN_CHARS = '*"\\/<>:|?';
/** Legal in a file name, but a link to such a file cannot be written. */
const LINK_BREAKING = /[#^[\]|]/;
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_NAME_BYTES = 255;

const encoder = new TextEncoder();

/** What the user typed, made storable: control characters become spaces, the ends are trimmed. */
export function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[  ]/g, ' ').trim().normalize('NFC');
}

/**
 * Why `name` (the part the user edits, without the extension that is kept for them) cannot be used,
 * as a sentence for the user; `null` when it can. `extension` is the suffix that will be appended.
 */
export function nameProblem(name: string, extension: string = ''): string | null {
  if (name === '') return t('name.empty');
  for (const char of FORBIDDEN_CHARS) {
    if (name.includes(char)) return t('name.chars', { chars: FORBIDDEN_CHARS.split('').join(' ') });
  }
  if (name.startsWith('.')) return t('name.dot');
  const full = extension ? `${name}.${extension}` : name;
  if (/[. ]$/.test(full)) return t('name.trailing');
  const stem = full.split('.')[0] ?? full;
  if (DEVICE_NAME.test(stem.trim())) return t('name.reserved', { name: stem.trim() });
  if (encoder.encode(full).length > MAX_NAME_BYTES) return t('name.long');
  return null;
}

/** Whether links to a file with this name would be broken. */
export function breaksLinks(name: string): boolean {
  return LINK_BREAKING.test(name);
}
