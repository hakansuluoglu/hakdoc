import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyPlatformBodyClasses, detectMobileOs, detectOs, detectSafari, getLanguage, languageFromTag,
  onPlatformProfileChange, Platform, refreshPlatformProfile, TABLET_MEDIA_QUERY, watchPlatformProfile,
} from './platform';

const UA = {
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  winEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
  android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
};

describe('user-agent detection', () => {
  it('detects the OS with the reference rules', () => {
    expect(detectOs(UA.macChrome)).toBe('macos');
    expect(detectOs(UA.iphone)).toBe('macos'); // iOS pretends to be a Mac
    expect(detectOs(UA.winEdge)).toBe('windows');
    expect(detectOs(UA.linuxFirefox)).toBe('linux');
    expect(detectOs(UA.android)).toBe('linux'); // Android user agents contain "Linux"
    expect(detectOs('curl/8')).toBeNull();
    expect(detectOs('something mac-ish')).toBeNull(); // case-sensitive
  });

  it('detects Safari only when neither chrome nor android precedes it', () => {
    expect(detectSafari(UA.macSafari)).toBe(true);
    expect(detectSafari(UA.iphone)).toBe(true);
    expect(detectSafari(UA.macChrome)).toBe(false);
    expect(detectSafari(UA.winEdge)).toBe(false);
    expect(detectSafari(UA.android)).toBe(false);
    expect(detectSafari(UA.linuxFirefox)).toBe(false);
  });

  it('detects the real mobile device family for the body classes', () => {
    expect(detectMobileOs(UA.iphone)).toBe('ios');
    expect(detectMobileOs(UA.macSafari, 5)).toBe('ios'); // iPadOS in desktop mode
    expect(detectMobileOs(UA.macSafari, 0)).toBeNull();
    expect(detectMobileOs(UA.android)).toBe('android');
    expect(detectMobileOs(UA.winEdge, 10)).toBeNull();
  });
});

describe('Platform', () => {
  it('presents the mobile-class profile', () => {
    expect(Platform.isMobile).toBe(true);
    expect(Platform.isMobileApp).toBe(true);
    expect(Platform.isDesktop).toBe(false);
    expect(Platform.isDesktopApp).toBe(false);
    expect(Platform.isIosApp).toBe(false);
    expect(Platform.isAndroidApp).toBe(false);
    expect(Platform.isPhone).toBe(!Platform.isTablet);
  });

  it('derives the OS flags from the real user agent', () => {
    const os = detectOs(navigator.userAgent);
    expect(Platform.isMacOS).toBe(os === 'macos');
    expect(Platform.isWin).toBe(os === 'windows');
    expect(Platform.isLinux).toBe(os === 'linux');
    expect(Platform.isSafari).toBe(detectSafari(navigator.userAgent));
  });

  it('points resourcePathPrefix at the file endpoint of this origin', () => {
    expect(Platform.resourcePathPrefix).toBe(`${location.origin}/api/fs/file?path=`);
  });

  it('computes the capability getters live from the flags', () => {
    const saved = { isPhone: Platform.isPhone, isTablet: Platform.isTablet };
    try {
      expect(Platform.canPopoutWindow).toBe(false);
      expect(Platform.canOpenExternalFiles).toBe(false);
      expect(Platform.canExportPdf).toBe(true);
      expect(Platform.canUseSystemTrash).toBe(true);
      Platform.isPhone = true;
      Platform.isTablet = false;
      expect([Platform.canStackTabs, Platform.canSplit, Platform.canDisplayRibbon, Platform.canPinSidebar]).toEqual([false, false, false, false]);
      Platform.isPhone = false;
      Platform.isTablet = true;
      expect([Platform.canStackTabs, Platform.canSplit, Platform.canDisplayRibbon, Platform.canPinSidebar]).toEqual([true, true, true, true]);
    } finally {
      Object.assign(Platform, saved);
    }
  });

  it('carries the undeclared fields with their initial values', () => {
    expect(Platform.mobileSoftKeyboardVisible).toBe(false);
    expect(Platform.hasHaptics).toBe(false);
    expect(typeof Platform.hasPhysicalKeyboard).toBe('boolean');
    expect(typeof Platform.supportsIndexedDb).toBe('boolean');
    for (const key of ['version', 'build', 'manufacturer', 'model', 'osName', 'osVersion', 'deviceName'] as const) {
      expect(Platform[key]).toBe('');
    }
  });
});

describe('phone / tablet profile', () => {
  /** A stand-in window whose media query the test flips by hand. */
  function fakeWindow(matches: boolean) {
    const listeners = new Set<() => void>();
    const query = {
      matches,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    };
    const matchMedia = vi.fn(() => query);
    return {
      win: { matchMedia } as unknown as Window,
      matchMedia,
      listenerCount: () => listeners.size,
      set(next: boolean) {
        query.matches = next;
        for (const listener of [...listeners]) listener();
      },
    };
  }

  let stop: () => void = () => {};
  const saved = { isPhone: Platform.isPhone, isTablet: Platform.isTablet };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.className = '';
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    Platform.mobileSoftKeyboardVisible = false;
    Object.assign(Platform, saved);
    // Hand the live query back to the real window for the other tests.
    watchPlatformProfile(window);
  });

  it('uses the observed media query and follows it with a 10 ms debounce', () => {
    const fake = fakeWindow(true);
    stop = watchPlatformProfile(fake.win);
    expect(fake.matchMedia).toHaveBeenCalledWith(TABLET_MEDIA_QUERY);
    expect(TABLET_MEDIA_QUERY).toBe('(min-width: 600px) and (min-height: 600px)');
    expect([Platform.isPhone, Platform.isTablet]).toEqual([false, true]);

    applyPlatformBodyClasses(document);
    expect(document.body.classList.contains('is-tablet')).toBe(true);
    expect(document.body.classList.contains('is-phone')).toBe(false);

    const changes: string[] = [];
    const unsubscribe = onPlatformProfileChange((profile) => changes.push(profile));

    fake.set(false);
    vi.advanceTimersByTime(9);
    expect(Platform.isPhone).toBe(false); // still debouncing
    vi.advanceTimersByTime(1);
    expect([Platform.isPhone, Platform.isTablet]).toEqual([true, false]);
    expect(document.body.classList.contains('is-phone')).toBe(true);
    expect(document.body.classList.contains('is-tablet')).toBe(false);
    expect(changes).toEqual(['phone']);

    unsubscribe();
    fake.set(true);
    vi.advanceTimersByTime(10);
    expect([Platform.isPhone, Platform.isTablet]).toEqual([false, true]);
    expect(changes).toEqual(['phone']);
  });

  it('stays frozen while the soft keyboard is visible and catches up on refresh', () => {
    const fake = fakeWindow(true);
    stop = watchPlatformProfile(fake.win);
    Platform.mobileSoftKeyboardVisible = true;
    fake.set(false);
    vi.advanceTimersByTime(10);
    expect([Platform.isPhone, Platform.isTablet]).toEqual([false, true]);
    Platform.mobileSoftKeyboardVisible = false;
    refreshPlatformProfile();
    expect([Platform.isPhone, Platform.isTablet]).toEqual([true, false]);
  });

  it('stops listening when asked', () => {
    const fake = fakeWindow(true);
    const stopFake = watchPlatformProfile(fake.win);
    expect(fake.listenerCount()).toBe(1);
    stopFake();
    expect(fake.listenerCount()).toBe(0);
  });
});

describe('applyPlatformBodyClasses', () => {
  const saved = { isMacOS: Platform.isMacOS, isWin: Platform.isWin, isLinux: Platform.isLinux };
  beforeEach(() => {
    document.body.className = 'theme-dark custom';
  });
  afterEach(() => {
    Object.assign(Platform, saved);
    document.body.className = '';
  });

  it('sets the platform classes for this profile and leaves foreign classes alone', () => {
    Object.assign(Platform, { isMacOS: false, isWin: false, isLinux: true });
    applyPlatformBodyClasses(document);
    const classes = [...document.body.classList];
    expect(classes).toContain('theme-dark');
    expect(classes).toContain('custom');
    expect(classes).toContain('mod-linux');
    expect(classes).toContain('is-mobile');
    expect(classes).toContain('styled-scrollbars');
    expect(classes).toContain(Platform.isTablet ? 'is-tablet' : 'is-phone');
    expect(classes).not.toContain(Platform.isTablet ? 'is-phone' : 'is-tablet');
    for (const absent of ['mod-macos', 'mod-windows', 'is-ios', 'is-android', 'obsidian-app', 'is-focused', 'emulate-mobile']) {
      expect(classes, absent).not.toContain(absent);
    }
  });

  it('uses mod-macos without styled-scrollbars on Apple platforms and is idempotent', () => {
    Object.assign(Platform, { isMacOS: true, isWin: false, isLinux: false });
    applyPlatformBodyClasses(document);
    applyPlatformBodyClasses(document);
    const classes = [...document.body.classList];
    expect(classes.filter((cls) => cls === 'mod-macos')).toHaveLength(1);
    expect(classes).not.toContain('styled-scrollbars');
    expect(classes).not.toContain('mod-linux');
  });

  it('sets no OS class when the OS is unknown', () => {
    Object.assign(Platform, { isMacOS: false, isWin: false, isLinux: false });
    applyPlatformBodyClasses(document);
    expect([...document.body.classList].filter((cls) => cls.startsWith('mod-'))).toEqual([]);
  });
});

describe('getLanguage', () => {
  afterEach(() => {
    localStorage.removeItem('language');
  });

  it('returns the stored language key when present', () => {
    localStorage.setItem('language', 'tr');
    expect(getLanguage()).toBe('tr');
  });

  it('follows the browser language when the key is absent', () => {
    expect(getLanguage()).toBe(languageFromTag(navigator.language));
  });

  it('maps browser tags: exact tag, then primary subtag, else en', () => {
    expect(languageFromTag('en-US')).toBe('en');
    expect(languageFromTag('en-GB')).toBe('en-GB');
    expect(languageFromTag('pt-BR')).toBe('pt-BR');
    expect(languageFromTag('pt-PT')).toBe('pt');
    expect(languageFromTag('tr-TR')).toBe('tr');
    expect(languageFromTag('zh-tw')).toBe('zh-TW');
    expect(languageFromTag('zh-CN')).toBe('zh');
    expect(languageFromTag('xx-YY')).toBe('en');
    expect(languageFromTag(undefined)).toBe('en');
  });
});
