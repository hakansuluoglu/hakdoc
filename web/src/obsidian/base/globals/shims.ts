// Environment shims that are not in the typings (globals-and-dom §3, second table). Each one only
// fills a gap; a native implementation is never replaced. The `prepend` and `startsWith`/`endsWith`
// polyfills of the reference are omitted: every browser HakDoc targets has had them for years.
import { defineIfFalsy, type Realm } from './define';

export function installShims(win: Realm): void {
  const w = win as unknown as Record<string, any>;

  // Desktop Safari and Firefox have no TouchEvent; `x instanceof TouchEvent` must not throw there.
  if (typeof w.TouchEvent === 'undefined') w.TouchEvent = function TouchEvent() {};

  if (typeof w.ResizeObserver === 'undefined') {
    w.ResizeObserver = class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }

  if (typeof w.matchMedia === 'function') {
    const native = w.matchMedia as (query: string) => MediaQueryList;
    let needsWrap = false;
    try {
      needsWrap = typeof native.call(win, 'all').addEventListener !== 'function';
    } catch {
      needsWrap = false;
    }
    if (needsWrap) {
      // Safari < 14 only has the deprecated addListener/removeListener pair.
      w.matchMedia = function matchMedia(query: string): MediaQueryList {
        const list = native.call(win, query) as unknown as Record<string, any>;
        if (typeof list.addEventListener !== 'function') {
          list.addEventListener = (_type: string, listener: (ev: MediaQueryListEvent) => unknown) => list.addListener(listener);
          list.removeEventListener = (_type: string, listener: (ev: MediaQueryListEvent) => unknown) => list.removeListener(listener);
        }
        return list as unknown as MediaQueryList;
      };
    }
  }

  if (typeof w.URL === 'function') {
    const URLCtor = w.URL as typeof URL;
    // Safari < 18.
    defineIfFalsy(URLCtor, 'parse', (url: string | URL, base?: string | URL): URL | null => {
      try {
        return new URLCtor(url, base);
      } catch {
        return null;
      }
    });
    defineIfFalsy(URLCtor, 'canParse', (url: string | URL, base?: string | URL): boolean => (URLCtor as any).parse(url, base) !== null);
  }
}
