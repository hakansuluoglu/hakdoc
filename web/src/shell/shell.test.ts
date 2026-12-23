import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { matchHotkey } from '../obsidian/base/keymap';
import { Platform } from '../obsidian/base/platform';
import { installContextMenuGuard, isNativeTextField } from './context-menu';
import { isStandalone } from './display-mode';
import { applyTabSafeHotkeys, TAB_SAFE_HOTKEYS } from './hotkeys';
import { keyboardVisible } from './keyboard';
import { installLongPress, LONG_PRESS_MS, SYNTHETIC_FLAG } from './long-press';
import { formatSize, plural, relativeTime, t } from './strings';
import { describeSync, isSettingsPath, saveGraceMs } from './sync-status';
import { toHexColour } from './theme-color';

afterEach(() => {
  document.body.empty();
  vi.useRealTimers();
});

describe('strings', () => {
  it('fills placeholders and chooses the plural form', () => {
    expect(t('panel.failed', { reason: 'EACCES' })).toBe('Not saved: EACCES');
    expect(plural('sync.offline', 1)).toBe('Offline · 1 change waiting');
    expect(plural('sync.offline', 3)).toBe('Offline · 3 changes waiting');
    expect(plural('sync.failed', 2)).toBe('2 changes not saved');
  });

  it('formats ages and sizes for the queue list', () => {
    const now = 1_000_000_000;
    expect(relativeTime(now - 20_000, now)).toBe('just now');
    expect(relativeTime(now - 60_000, now)).toBe('1 minute ago');
    expect(relativeTime(now - 5 * 3_600_000, now)).toBe('5 hours ago');
    expect(relativeTime(now - 49 * 3_600_000, now)).toBe('2 days ago');
    expect(relativeTime(now + 5000, now)).toBe('just now');
    expect(formatSize(554)).toBe('554 B');
    expect(formatSize(1400)).toBe('1.4 kB');
    expect(formatSize(2_000_000)).toBe('2.0 MB');
  });
});

describe('describeSync: the most urgent state wins', () => {
  const base = { online: true, pending: 0, settingsPending: 0, failed: 0, unsaved: false, stalled: false };

  it('is "Saved" when nothing waits', () => {
    expect(describeSync(base)).toMatchObject({ kind: 'saved', label: 'Saved', icon: 'lucide-cloud-check' });
  });

  it('is "Saving…" while an editor has fresh changes, and "Unsaved changes" when they stay unwritten', () => {
    expect(describeSync({ ...base, unsaved: true })).toMatchObject({ kind: 'saving', label: 'Saving…' });
    expect(describeSync({ ...base, unsaved: true, stalled: true })).toMatchObject({ kind: 'unsaved', label: 'Unsaved changes' });
  });

  it('calls unwritten text stuck only after the editor\'s wait and the request deadline have passed', () => {
    expect(saveGraceMs()).toBeGreaterThan(2000 + 15_000);
    expect(saveGraceMs(60_000)).toBeGreaterThan(62_000);
  });

  it('counts what waits while offline', () => {
    expect(describeSync({ ...base, online: false })).toMatchObject({ kind: 'offline', label: 'Offline' });
    expect(describeSync({ ...base, online: false, pending: 2, unsaved: true })).toMatchObject({ kind: 'offline', label: 'Offline · 2 changes waiting' });
  });

  it('says that queued changes are going out once the connection is back', () => {
    expect(describeSync({ ...base, pending: 1 })).toMatchObject({ kind: 'sending', label: 'Sending 1 change…' });
  });

  it('puts a refused change above everything else', () => {
    expect(describeSync({ ...base, online: false, pending: 4, failed: 1, unsaved: true, stalled: true })).toMatchObject({ kind: 'failed', label: '1 change not saved' });
  });

  it('does not count settings and layout files as the user\'s changes', () => {
    expect(describeSync({ ...base, online: false, settingsPending: 2 })).toMatchObject({ kind: 'offline', label: 'Offline' });
    expect(describeSync({ ...base, settingsPending: 1 })).toMatchObject({ kind: 'saving', label: 'Saving…' });
    expect(isSettingsPath('.obsidian/workspace-mobile.json')).toBe(true);
    expect(isSettingsPath('.obsidian/plugins/dataview/data.json')).toBe(true);
    expect(isSettingsPath('cfg/app.json', 'cfg')).toBe(true);
    expect(isSettingsPath('Notes/.trash/Old.md')).toBe(true);
    expect(isSettingsPath('Notes/Version 1.2.md')).toBe(false);
  });
});

describe('context menu guard', () => {
  let stop: () => void;
  beforeEach(() => {
    stop = installContextMenuGuard(window);
  });
  afterEach(() => stop());

  const rightClick = (target: Element, init: MouseEventInit = {}): MouseEvent => {
    const evt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...init });
    // A real right click is trusted; a dispatched event is not, so the flag is forced for the test.
    Object.defineProperty(evt, 'isTrusted', { value: true });
    target.dispatchEvent(evt);
    return evt;
  };

  it('knows native text fields', () => {
    const input = document.body.createEl('input', { type: 'text' });
    const checkbox = document.body.createEl('input', { type: 'checkbox' });
    const area = document.body.createEl('textarea');
    const editor = document.body.createDiv({ attr: { contenteditable: 'true' } });
    const inside = editor.createSpan();
    const locked = document.body.createDiv({ attr: { contenteditable: 'false' } });
    expect([input, area, editor, inside].map(isNativeTextField)).toEqual([true, true, true, true]);
    expect([checkbox, locked, document.body, null].map(isNativeTextField)).toEqual([false, false, false, false]);
  });

  it('cancels the browser menu on app chrome', () => {
    expect(rightClick(document.body.createDiv()).defaultPrevented).toBe(true);
  });

  it('leaves it in text fields and when Shift asks for it', () => {
    expect(rightClick(document.body.createEl('textarea')).defaultPrevented).toBe(false);
    expect(rightClick(document.body.createDiv(), { shiftKey: true }).defaultPrevented).toBe(false);
  });

  it('does not touch a synthesised event: its `defaultPrevented` reports whether the app took it', () => {
    const evt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.body.createDiv().dispatchEvent(evt);
    expect(evt.defaultPrevented).toBe(false);
  });
});

describe('long press', () => {
  let stop: () => void;
  let target: HTMLElement;
  let seen: MouseEvent[];

  const touch = (type: string, x: number, y: number, el: Element = target, id = 1): TouchEvent => {
    const point = { identifier: id, target: el, clientX: x, clientY: y, screenX: x, screenY: y, pageX: x, pageY: y };
    const ended = type === 'touchend' || type === 'touchcancel';
    const evt = new Event(type, { bubbles: true, cancelable: type !== 'touchcancel' }) as TouchEvent;
    Object.defineProperty(evt, 'touches', { value: ended ? [] : [point] });
    Object.defineProperty(evt, 'changedTouches', { value: [point] });
    el.dispatchEvent(evt);
    return evt;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    stop = installLongPress(window);
    target = document.body.createDiv();
    seen = [];
    target.addEventListener('contextmenu', (evt) => seen.push(evt));
  });
  afterEach(() => stop());

  it('sends one contextmenu to the pressed element after the delay, at the finger', () => {
    touch('touchstart', 40, 60);
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(seen).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(seen).toHaveLength(1);
    const evt = seen[0] as MouseEvent & Record<string, unknown>;
    expect([evt.clientX, evt.clientY, evt.button, evt.bubbles, evt.cancelable]).toEqual([40, 60, 2, true, true]);
    expect(evt[SYNTHETIC_FLAG]).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(seen).toHaveLength(1);
  });

  it('is cancelled by movement beyond the slop, by lifting early, by a second finger and by a scroll', () => {
    touch('touchstart', 40, 60);
    touch('touchmove', 40, 75);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    touch('touchend', 40, 75);

    touch('touchstart', 40, 60);
    vi.advanceTimersByTime(LONG_PRESS_MS - 100);
    touch('touchend', 40, 60);
    vi.advanceTimersByTime(500);

    touch('touchstart', 40, 60);
    const second = new Event('touchstart', { bubbles: true }) as TouchEvent;
    Object.defineProperty(second, 'touches', { value: [{ identifier: 1 }, { identifier: 2 }] });
    target.dispatchEvent(second);
    vi.advanceTimersByTime(LONG_PRESS_MS);

    touch('touchstart', 40, 60);
    window.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(seen).toHaveLength(0);
  });

  it('tolerates a finger that trembles', () => {
    touch('touchstart', 40, 60);
    touch('touchmove', 44, 63);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(seen).toHaveLength(1);
  });

  it('leaves text fields and editors to the system', () => {
    const editor = document.body.createDiv({ attr: { contenteditable: 'true' } });
    const fromEditor: Event[] = [];
    editor.addEventListener('contextmenu', (evt) => fromEditor.push(evt));
    touch('touchstart', 10, 10, editor);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(fromEditor).toHaveLength(0);
  });

  it('keeps the release from clicking when a menu took the press, and only then', () => {
    target.addEventListener('contextmenu', (evt) => evt.preventDefault());
    touch('touchstart', 40, 60);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(touch('touchend', 40, 60).defaultPrevented).toBe(true);

    const plain = document.body.createDiv();
    touch('touchstart', 40, 60, plain);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(touch('touchend', 40, 60, plain).defaultPrevented).toBe(false);
  });

  it("yields to the browser's own event and never doubles it", () => {
    const native = (): MouseEvent => {
      const evt = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      Object.defineProperty(evt, 'isTrusted', { value: true });
      target.dispatchEvent(evt);
      return evt;
    };
    // The browser is first: ours is dropped.
    touch('touchstart', 40, 60);
    vi.advanceTimersByTime(300);
    native();
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(seen).toHaveLength(1);
    touch('touchend', 40, 60);

    // Ours was first: the browser's is swallowed.
    seen.length = 0;
    touch('touchstart', 40, 60);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    native();
    expect(seen).toHaveLength(1);
    expect((seen[0] as MouseEvent & Record<string, unknown>)[SYNTHETIC_FLAG]).toBe(true);
  });
});

describe('soft keyboard detection', () => {
  it('needs a focused text field and a real loss of height', () => {
    expect(keyboardVisible({ inset: 300, shrunk: 0 }, true)).toBe(true);
    expect(keyboardVisible({ inset: 0, shrunk: 280 }, true)).toBe(true);
    expect(keyboardVisible({ inset: 300, shrunk: 0 }, false)).toBe(false);
    // A browser toolbar that slides in is not a keyboard.
    expect(keyboardVisible({ inset: 50, shrunk: 60 }, true)).toBe(false);
  });
});

describe('theme colour', () => {
  it('turns computed colours into the hex form a meta tag takes', () => {
    expect(toHexColour('rgb(23, 26, 34)')).toBe('#171a22');
    expect(toHexColour('rgba(254, 253, 252, 1)')).toBe('#fefdfc');
    expect(toHexColour('rgb(23 26 34 / 0.5)')).toBe('#171a22');
    expect(toHexColour('rgba(0, 0, 0, 0)')).toBeNull();
    expect(toHexColour('transparent')).toBeNull();
  });
});

describe('display mode', () => {
  it('reads the installed state from the media query or from the iOS flag', () => {
    const tab = { navigator: {}, matchMedia: () => ({ matches: false }) } as unknown as Window;
    const installed = { navigator: {}, matchMedia: (query: string) => ({ matches: query.includes('standalone') }) } as unknown as Window;
    const ios = { navigator: { standalone: true } } as unknown as Window;
    expect([isStandalone(tab), isStandalone(installed), isStandalone(ios)]).toEqual([false, true, true]);
  });
});

describe('shortcuts a browser tab keeps for itself', () => {
  const fakeApp = (defaults: Record<string, Array<{ modifiers: string[]; key: string }>>) => {
    const store = { ...defaults };
    return {
      store,
      app: {
        commands: { findCommand: (id: string) => (id in store ? { id } : undefined) },
        hotkeyManager: {
          getDefaultHotkeys: (id: string) => store[id],
          addDefaultHotkeys: (id: string, hotkeys: Array<{ modifiers: string[]; key: string }>) => {
            store[id] = hotkeys;
          },
        },
      } as never,
    };
  };

  it('covers new tab, close, new note, reopen, tab switching and the nine tab numbers', () => {
    expect(Object.keys(TAB_SAFE_HOTKEYS).sort()).toEqual(
      [
        'file-explorer:new-file',
        'workspace:close',
        'workspace:goto-last-tab',
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `workspace:goto-tab-${n}`),
        'workspace:new-tab',
        'workspace:next-tab',
        'workspace:previous-tab',
        'workspace:undo-close-pane',
      ].sort(),
    );
    expect(TAB_SAFE_HOTKEYS['workspace:new-tab']).toEqual({ modifiers: ['Ctrl', 'Alt'], key: 'T' });
  });

  it('lists the reachable shortcut first in a tab and the reference one first when installed, without piling up', () => {
    const { app, store } = fakeApp({ 'workspace:new-tab': [{ modifiers: ['Mod'], key: 'T' }], 'workspace:close': [] });
    applyTabSafeHotkeys(app, false);
    expect(store['workspace:new-tab']).toEqual([
      { modifiers: ['Ctrl', 'Alt'], key: 'T' },
      { modifiers: ['Mod'], key: 'T' },
    ]);
    applyTabSafeHotkeys(app, true);
    applyTabSafeHotkeys(app, true);
    expect(store['workspace:new-tab']).toEqual([
      { modifiers: ['Mod'], key: 'T' },
      { modifiers: ['Ctrl', 'Alt'], key: 'T' },
    ]);
    // A command its owner gave no shortcut keeps none, and a missing command is skipped.
    expect(store['workspace:close']).toEqual([]);
    expect(store['file-explorer:new-file']).toBeUndefined();
  });

  describe('on Windows, where AltGr arrives as Ctrl+Alt', () => {
    const saved = { win: Platform.isWin, mac: Platform.isMacOS };
    beforeEach(() => {
      Platform.isWin = true;
      Platform.isMacOS = false;
    });
    afterEach(() => {
      Platform.isWin = saved.win;
      Platform.isMacOS = saved.mac;
    });
    const altGr = (key: string, code: string, init: KeyboardEventInit = {}): KeyboardEvent =>
      new KeyboardEvent('keydown', { key, code, ctrlKey: true, altKey: true, bubbles: true, cancelable: true, ...init });

    it('leaves the characters AltGr types to the editor instead of running a tab command', () => {
      // German: AltGr+7/8/9 type { [ ]. Turkish Q: AltGr+3 types #, AltGr+T the lira sign. Hungarian: AltGr+1 is a dead key.
      expect(matchHotkey(altGr('[', 'Digit8'), TAB_SAFE_HOTKEYS['workspace:goto-tab-8']!)).toBe(false);
      expect(matchHotkey(altGr('{', 'Digit7'), TAB_SAFE_HOTKEYS['workspace:goto-tab-7']!)).toBe(false);
      expect(matchHotkey(altGr(']', 'Digit9'), TAB_SAFE_HOTKEYS['workspace:goto-last-tab']!)).toBe(false);
      expect(matchHotkey(altGr('#', 'Digit3'), TAB_SAFE_HOTKEYS['workspace:goto-tab-3']!)).toBe(false);
      expect(matchHotkey(altGr('₺', 'KeyT'), TAB_SAFE_HOTKEYS['workspace:new-tab']!)).toBe(false);
      expect(matchHotkey(altGr('Dead', 'Digit1'), TAB_SAFE_HOTKEYS['workspace:goto-tab-1']!)).toBe(false);
    });

    it('still runs the shortcut where the key types no character of its own', () => {
      expect(matchHotkey(altGr('8', 'Digit8'), TAB_SAFE_HOTKEYS['workspace:goto-tab-8']!)).toBe(true);
      expect(matchHotkey(altGr('t', 'KeyT'), TAB_SAFE_HOTKEYS['workspace:new-tab']!)).toBe(true);
      expect(matchHotkey(altGr('T', 'KeyT', { shiftKey: true }), TAB_SAFE_HOTKEYS['workspace:undo-close-pane']!)).toBe(true);
      expect(matchHotkey(altGr('PageDown', 'PageDown'), TAB_SAFE_HOTKEYS['workspace:next-tab']!)).toBe(true);
    });

    it('changes nothing elsewhere: Control+Option on a Mac and Shift or Alt alone still use the physical key', () => {
      expect(matchHotkey(new KeyboardEvent('keydown', { key: '!', code: 'Digit1', ctrlKey: true, shiftKey: true }), { modifiers: ['Mod', 'Shift'], key: '1' })).toBe(true);
      expect(matchHotkey(new KeyboardEvent('keydown', { key: '†', code: 'KeyT', altKey: true }), { modifiers: ['Alt'], key: 'T' })).toBe(true);
      Platform.isWin = false;
      Platform.isMacOS = true;
      expect(matchHotkey(altGr('†', 'KeyT'), TAB_SAFE_HOTKEYS['workspace:new-tab']!)).toBe(true);
    });
  });
});

describe('file drop guard', () => {
  const drag = (type: string, types: string[]): DragEvent => {
    const evt = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(evt, 'dataTransfer', { value: { types, dropEffect: 'copy' } });
    return evt;
  };

  it('refuses a desktop file that no drop target took, and leaves handled drops and text alone', async () => {
    const { installFileDropGuard } = await import('./gestures');
    const remove = installFileDropGuard(window);
    try {
      const target = document.body.createDiv();
      // Nobody handles it: the browser would open the file in place of the app.
      const stray = drag('drop', ['Files']);
      target.dispatchEvent(stray);
      expect(stray.defaultPrevented).toBe(true);
      const over = drag('dragover', ['Files']);
      target.dispatchEvent(over);
      expect(over.defaultPrevented).toBe(true);
      expect(over.dataTransfer!.dropEffect).toBe('none');
      // A target that takes files keeps its own drop effect.
      const taker = document.body.createDiv();
      taker.addEventListener('dragover', (evt) => evt.preventDefault());
      const taken = drag('dragover', ['Files']);
      taker.dispatchEvent(taken);
      expect(taken.dataTransfer!.dropEffect).toBe('copy');
      // Dragged text is none of its business.
      const text = drag('drop', ['text/plain']);
      target.dispatchEvent(text);
      expect(text.defaultPrevented).toBe(false);
    } finally {
      remove();
    }
    const after = drag('drop', ['Files']);
    document.body.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});
