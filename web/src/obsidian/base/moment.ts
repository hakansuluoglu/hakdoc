import type * as O from 'obsidian';
// The build with every locale registered, as upstream ships it: plugins call `moment.locale(code)`
// synchronously and expect the locale data to be there. It is one self-contained file, so there is
// exactly one moment instance no matter how the bundler resolves the bare `moment` id.
import momentWithLocales from 'moment/min/moment-with-locales';
import { getLanguage } from './platform';

export const moment: typeof O.moment = momentWithLocales;

// Locale ids that differ from the UI language code.
const LOCALE_REMAP: Record<string, string> = { zh: 'zh-cn', cz: 'cs', no: 'nb' };

/**
 * Makes the UI language moment's global locale. English keeps the built-in default; a language
 * without locale data leaves the current locale untouched. Returns the locale now in effect.
 */
export function applyMomentLocale(language: string = getLanguage()): string {
  const code = language.toLowerCase();
  if (code === 'en') return moment.locale('en');
  const wanted = LOCALE_REMAP[code] ?? code;
  // moment.locale() silently ignores unknown ids, so test membership first to keep the result honest.
  if (moment.locales().includes(wanted)) return moment.locale(wanted);
  return moment.locale();
}

// Same moment as upstream at start-up: the UI language decides the locale before any plugin runs.
applyMomentLocale();
