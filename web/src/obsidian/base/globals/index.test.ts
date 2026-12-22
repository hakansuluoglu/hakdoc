import { describe, expect, it } from 'vitest';
import { installGlobals } from './index';

// Installing into a second realm is not exercised here: happy-dom shares base prototypes such as
// Node.prototype between its Window instances, so a second install would rebind the first window's
// helpers. Browsers give every realm its own prototypes; that case needs a real-browser test.

describe('installGlobals', () => {
  it('has run for the test window (web/src/test/setup.ts)', () => {
    expect(typeof createEl).toBe('function');
    expect(typeof document.body.createDiv).toBe('function');
    expect(typeof [].first).toBe('function');
    expect(window.moment).toBeDefined();
  });

  it('is idempotent: a second call leaves every helper and value as it is', () => {
    const before = {
      createEl: window.createEl,
      addClass: Element.prototype.addClass,
      on: HTMLElement.prototype.on,
      first: Array.prototype.first,
      moment: window.moment,
    };
    const other = document.implementation.createHTMLDocument('other');
    window.activeDocument = other;
    try {
      installGlobals(window);
      installGlobals();
      expect(window.createEl).toBe(before.createEl);
      expect(Element.prototype.addClass).toBe(before.addClass);
      expect(HTMLElement.prototype.on).toBe(before.on);
      expect(Array.prototype.first).toBe(before.first);
      expect(window.moment).toBe(before.moment);
      // A re-install must not reset state the app has changed since.
      expect(window.activeDocument).toBe(other);
    } finally {
      window.activeDocument = document;
    }
  });

  it('does not define the globals that belong to other modules', () => {
    const w = window as unknown as Record<string, unknown>;
    for (const name of ['app', 'Notice', 'request', 'requestUrl', 'DOMPurify', 'CodeMirror', 'Prism', 'require', 'electron', 'Capacitor', 'process', 'Buffer']) {
      // `process` and `Buffer` exist in the Node-based test runner itself; the installer must not be their source.
      if (name === 'process' || name === 'Buffer') continue;
      expect(w[name], name).toBeUndefined();
    }
  });
});
