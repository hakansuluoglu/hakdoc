// The on-screen keyboard. ui/viewport.ts already publishes its height as `--keyboard-height` on
// `body`; this adds what the app frame needs around it:
//
// - `Platform.mobileSoftKeyboardVisible` and the body class `mod-soft-keyboard`, so the phone/tablet
//   profile is not re-evaluated while the keyboard has shrunk the window, and the stylesheet can
//   end the app frame at the keyboard's top edge (shell.css);
// - Safari pans the page upwards to show the caret instead of resizing it; the pan is undone,
//   because the frame is resized instead and a panned frame leaves the header off screen;
// - the caret (or the focused field) is brought back into view once the frame has its new size.
import type { AppInternal } from '../obsidian/internal';
import { Platform, refreshPlatformProfile } from '../obsidian/base/platform';
import { isNativeTextField } from './context-menu';

/** Less than this is a toolbar or an accessory bar coming and going, not a keyboard. */
const MIN_KEYBOARD_PX = 120;

export interface KeyboardMetrics {
  /** Height the keyboard covers at the bottom of the layout viewport (Safari: the window does not resize). */
  inset: number;
  /** How much shorter the window is than the tallest it has been at this width (Chrome on Android: the window resizes). */
  shrunk: number;
}

/** Whether the numbers say an on-screen keyboard is up, given that a text field has the focus. */
export function keyboardVisible(metrics: KeyboardMetrics, editing: boolean): boolean {
  return editing && (metrics.inset >= MIN_KEYBOARD_PX || metrics.shrunk >= MIN_KEYBOARD_PX);
}

/** Follows the on-screen keyboard. Returns the function that stops it. */
export function installSoftKeyboard(app: AppInternal, win: Window = window): () => void {
  const doc = win.document;
  const visual = win.visualViewport;
  const touch = (): boolean => (typeof win.matchMedia === 'function' ? win.matchMedia('(pointer: coarse)').matches : false);
  let tallest = win.innerHeight;
  let width = win.innerWidth;
  let visible = false;
  let lastInset = 0;

  const revealCaret = (): void => {
    const focused = doc.activeElement;
    if (!(focused instanceof HTMLElement)) return;
    // Overlays keep their own field in view (ui/viewport.ts).
    if (focused.closest('.modal-container, .suggestion-container, .menu')) return;
    if (focused.closest('.cm-editor')) {
      const editor = app.workspace?.activeEditor?.editor;
      if (!editor) return;
      try {
        const cursor = editor.getCursor('head');
        editor.scrollIntoView({ from: cursor, to: cursor }, false);
      } catch (error) {
        console.error(error);
      }
      return;
    }
    if (isNativeTextField(focused)) focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const update = (): void => {
    if (win.innerWidth !== width) {
      // Rotation: the tallest height seen so far is of another orientation.
      width = win.innerWidth;
      tallest = win.innerHeight;
    }
    const editing = isNativeTextField(doc.activeElement);
    if (!editing) tallest = Math.max(tallest, win.innerHeight);
    const inset = visual && visual.scale === 1 ? Math.max(0, Math.round(win.innerHeight - visual.height - visual.offsetTop)) : 0;
    const next = touch() && keyboardVisible({ inset, shrunk: tallest - win.innerHeight }, editing);
    // The frame ends at the keyboard (shell.css), so the page itself must not stay panned.
    if (next && (win.scrollY !== 0 || win.scrollX !== 0)) win.scrollTo(0, 0);
    // The frame got shorter (the keyboard came up or grew a row): the caret may be under it now.
    const grew = next && (inset > lastInset || !visible);
    lastInset = next ? inset : 0;
    if (next !== visible) {
      visible = next;
      Platform.mobileSoftKeyboardVisible = next;
      doc.body.classList.toggle('mod-soft-keyboard', next);
      // The profile was frozen while the keyboard was up; look again now that it is gone.
      if (!next) refreshPlatformProfile();
    }
    if (grew) win.requestAnimationFrame(revealCaret);
  };

  const onFocus = (): void => {
    // The keyboard follows the focus by a few frames; `resize` reports it when it does.
    win.setTimeout(update, 0);
  };

  visual?.addEventListener('resize', update);
  visual?.addEventListener('scroll', update);
  win.addEventListener('resize', update);
  doc.addEventListener('focusin', onFocus);
  doc.addEventListener('focusout', onFocus);
  update();
  return () => {
    visual?.removeEventListener('resize', update);
    visual?.removeEventListener('scroll', update);
    win.removeEventListener('resize', update);
    doc.removeEventListener('focusin', onFocus);
    doc.removeEventListener('focusout', onFocus);
    if (visible) {
      Platform.mobileSoftKeyboardVisible = false;
      doc.body.classList.remove('mod-soft-keyboard');
      refreshPlatformProfile();
    }
  };
}
