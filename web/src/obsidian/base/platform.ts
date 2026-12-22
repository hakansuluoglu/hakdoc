import type * as O from 'obsidian';

// HakDoc presents the profile of a mobile-class host on every device (design/architecture.md,
// principle 7): there is no Node and no Electron, and plugins gate their Node code paths on exactly
// these flags. Contract: globals-and-dom §12, plugin-loader §7.

type PublicPlatform = typeof O.Platform;

/** `Platform` plus the members the reference app has but the typings do not declare. */
export interface HostPlatform extends PublicPlatform {
  readonly canExportPdf: boolean;
  readonly canPopoutWindow: boolean;
  readonly canOpenExternalFiles: boolean;
  readonly canStackTabs: boolean;
  readonly canSplit: boolean;
  readonly canDisplayRibbon: boolean;
  readonly canPinSidebar: boolean;
  readonly canUseSystemTrash: boolean;
  supportsIndexedDb: boolean;
  /** Set by the mobile shell; while true the phone/tablet profile is frozen. */
  mobileSoftKeyboardVisible: boolean;
  hasPhysicalKeyboard: boolean;
  hasHaptics: boolean;
  version: string;
  build: string;
  manufacturer: string;
  model: string;
  osName: string;
  osVersion: string;
  deviceName: string;
}

export type HostOs = 'macos' | 'windows' | 'linux' | null;

/** The phone/tablet threshold the reference app uses in mobile mode. */
export const TABLET_MEDIA_QUERY = '(min-width: 600px) and (min-height: 600px)';

/**
 * OS from the user agent: case-sensitive substring tests in this order. iOS user agents contain
 * `Mac` and Android ones contain `Linux`, so those devices report macOS and Linux on purpose.
 */
export function detectOs(userAgent: string): HostOs {
  if (userAgent.includes('Win')) return 'windows';
  if (userAgent.includes('Mac')) return 'macos';
  if (userAgent.includes('X11') || userAgent.includes('Linux')) return 'linux';
  return null;
}

/** Safari: the lower-cased user agent has `safari` with neither `chrome` nor `android` before it. */
export function detectSafari(userAgent: string): boolean {
  const lower = userAgent.toLowerCase();
  const index = lower.indexOf('safari');
  if (index === -1) return false;
  const before = lower.substring(0, index);
  return !before.includes('chrome') && !before.includes('android');
}

/** The real device family, used only for the `is-ios` / `is-android` body classes. */
export function detectMobileOs(userAgent: string, maxTouchPoints: number = 0): 'ios' | 'android' | null {
  if (/Android/.test(userAgent)) return 'android';
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'ios';
  // iPadOS identifies as a Mac; the touch screen gives it away.
  if (userAgent.includes('Mac') && maxTouchPoints > 1) return 'ios';
  return null;
}

const nav: Navigator | undefined = typeof navigator === 'undefined' ? undefined : navigator;
const userAgent = nav?.userAgent ?? '';
const os = detectOs(userAgent);

function mediaMatches(win: Window | undefined, query: string, fallback: boolean): boolean {
  try {
    return typeof win?.matchMedia === 'function' ? win.matchMedia(query).matches : fallback;
  } catch {
    return fallback;
  }
}

const mainWindow: Window | undefined = typeof window === 'undefined' ? undefined : window;
const startsAsTablet = mediaMatches(mainWindow, TABLET_MEDIA_QUERY, true);

export const Platform: HostPlatform = {
  isDesktop: false,
  isMobile: true,
  isDesktopApp: false,
  isMobileApp: true,
  // Decision for v2: neither native app is claimed, whatever the device. (plugin-loader §7.4 lists
  // "true on Apple/Android" as a derived value; the lead's brief overrides it.)
  isIosApp: false,
  isAndroidApp: false,
  isPhone: !startsAsTablet,
  isTablet: startsAsTablet,
  isMacOS: os === 'macos',
  isWin: os === 'windows',
  isLinux: os === 'linux',
  isSafari: detectSafari(userAgent),
  // Vault files are served by `GET /api/fs/file?path=`; `adapter.getResourcePath` must start with this.
  resourcePathPrefix: `${typeof location === 'undefined' ? '' : location.origin}/api/fs/file?path=`,

  get canExportPdf(): boolean {
    return this.isDesktopApp || this.isMobileApp;
  },
  get canPopoutWindow(): boolean {
    return this.isDesktopApp && this.isDesktop;
  },
  get canOpenExternalFiles(): boolean {
    return this.isDesktopApp && this.isDesktop;
  },
  get canStackTabs(): boolean {
    return !this.isPhone;
  },
  get canSplit(): boolean {
    return !this.isPhone;
  },
  get canDisplayRibbon(): boolean {
    return !this.isPhone;
  },
  get canPinSidebar(): boolean {
    return this.isMobile && !this.isPhone;
  },
  get canUseSystemTrash(): boolean {
    return !this.isAndroidApp;
  },
  supportsIndexedDb: !!(mainWindow && 'indexedDB' in mainWindow && mainWindow.indexedDB),
  mobileSoftKeyboardVisible: false,
  // Upstream asks the device. A browser cannot, so a fine pointer that can hover stands in for
  // "laptop, desktop or tablet with keyboard case".
  hasPhysicalKeyboard: mediaMatches(mainWindow, '(any-hover: hover) and (any-pointer: fine)', false),
  hasHaptics: false,
  version: '',
  build: '',
  manufacturer: '',
  model: '',
  osName: '',
  osVersion: '',
  deviceName: '',
};

// --- phone / tablet profile, kept live ---------------------------------------------------------

type ProfileListener = (profile: 'phone' | 'tablet') => void;

const profileListeners = new Set<ProfileListener>();
const classedDocuments = new Set<Document>();
let profileQuery: MediaQueryList | undefined;

function applyProfileClasses(doc: Document): void {
  const body = doc.body;
  if (!body) return;
  body.classList.toggle('is-phone', Platform.isMobile && Platform.isPhone);
  body.classList.toggle('is-tablet', Platform.isMobile && Platform.isTablet);
}

/**
 * Re-reads the viewport and updates `isPhone` / `isTablet`, the body classes of every document
 * passed to `applyPlatformBodyClasses`, and the profile listeners. Called automatically when the
 * media query changes; call it yourself after clearing `Platform.mobileSoftKeyboardVisible`.
 */
export function refreshPlatformProfile(): void {
  // The soft keyboard shrinks the viewport; that must not turn a tablet into a phone.
  if (Platform.mobileSoftKeyboardVisible || !profileQuery) return;
  const tablet = profileQuery.matches;
  if (Platform.isTablet === tablet && Platform.isPhone === !tablet) return;
  Platform.isTablet = tablet;
  Platform.isPhone = !tablet;
  for (const doc of classedDocuments) applyProfileClasses(doc);
  for (const listener of [...profileListeners]) listener(tablet ? 'tablet' : 'phone');
}

/** Subscribes to phone <-> tablet switches. Returns the unsubscribe function. */
export function onPlatformProfileChange(listener: ProfileListener): () => void {
  profileListeners.add(listener);
  return () => {
    profileListeners.delete(listener);
  };
}

/**
 * Starts following the viewport of `win`. Runs once for the main window when this module loads;
 * exported so tests can drive it with a stand-in window. Returns a function that stops following.
 */
export function watchPlatformProfile(win: Window): () => void {
  if (typeof win.matchMedia !== 'function') return () => {};
  const query = win.matchMedia(TABLET_MEDIA_QUERY);
  profileQuery = query;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Same 10 ms debounce as the reference: a rotation fires several changes in a row.
  const onChange = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      refreshPlatformProfile();
    }, 10);
  };
  query.addEventListener('change', onChange);
  refreshPlatformProfile();
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    query.removeEventListener('change', onChange);
    if (profileQuery === query) profileQuery = undefined;
  };
}

if (mainWindow) watchPlatformProfile(mainWindow);

/**
 * Puts the platform classes on `<body>` (globals-and-dom §12.2) for the profile above: one of
 * `mod-macos` / `mod-windows` / `mod-linux`, `is-mobile`, `is-phone` or `is-tablet` (kept live from
 * then on), `is-ios` / `is-android` on those devices, and `styled-scrollbars` off macOS.
 *
 * Not set here, because they are not platform facts: `obsidian-app`, `is-focused`, the theme class
 * and the config-driven classes.
 */
export function applyPlatformBodyClasses(doc: Document = document): void {
  const body = doc.body;
  if (!body) return;
  const list = body.classList;
  list.toggle('mod-macos', Platform.isMacOS);
  list.toggle('mod-windows', Platform.isWin);
  list.toggle('mod-linux', Platform.isLinux);
  list.toggle('is-mobile', Platform.isMobile);
  const device = Platform.isMobile ? detectMobileOs(userAgent, nav?.maxTouchPoints ?? 0) : null;
  list.toggle('is-ios', device === 'ios');
  list.toggle('is-android', device === 'android');
  list.toggle('styled-scrollbars', !Platform.isMacOS);
  classedDocuments.add(doc);
  applyProfileClasses(doc);
}

// --- UI language ---------------------------------------------------------------------------------

// Language codes of the reference app's translation set (public list in the obsidian-translations
// README). Plugins key their own string tables on these codes.
const LANGUAGES = [
  'en', 'af', 'am', 'ar', 'az', 'be', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'dv', 'el', 'en-GB', 'eo', 'es', 'eu',
  'fa', 'fi', 'fr', 'ga', 'gl', 'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ka', 'kab', 'km', 'kn', 'ko', 'ky',
  'la', 'lt', 'lv', 'ml', 'ms', 'nan-TW', 'ne', 'nl', 'nn', 'no', 'oc', 'or', 'pl', 'pt', 'pt-BR', 'ro', 'ru',
  'sa', 'si', 'sk', 'sl', 'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tl', 'tr', 'tt', 'uk', 'ur', 'uz', 'vi',
  'zh', 'zh-TW',
];

/** Maps a browser language tag to a supported code: exact tag, then primary subtag, else `en`. */
export function languageFromTag(tag: string | undefined | null): string {
  if (!tag) return 'en';
  const find = (wanted: string): string | undefined => LANGUAGES.find((code) => code.toLowerCase() === wanted.toLowerCase());
  return find(tag) ?? find(tag.split('-')[0] as string) ?? 'en';
}

/**
 * The UI language code. The `language` localStorage key is the contract (Calendar, Kanban and Style
 * Settings read it directly); when it is absent the language follows the browser.
 */
export function getLanguage(): string {
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem('language');
    if (stored) return stored;
  } catch {
    // Storage can be blocked; fall through to the browser language.
  }
  return languageFromTag(nav?.language);
}
