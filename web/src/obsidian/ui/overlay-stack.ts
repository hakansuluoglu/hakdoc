// The overlays that are open right now, in the order they were opened. The app shell asks for the
// topmost one when the user goes back (browser Back button, the back swipe on a phone) and calls
// its `onHistoryBack()`. Modal, Menu and PopoverSuggest register themselves; anything else that
// should close on "back" can do the same.

/** Something on screen that "back" dismisses. */
export interface HistoryBackTarget {
  onHistoryBack(): void;
}

const stack: HistoryBackTarget[] = [];

/** Registers an overlay as the topmost one. Registering it again moves it to the top. */
export function pushOverlay(overlay: HistoryBackTarget): void {
  removeOverlay(overlay);
  stack.push(overlay);
}

/** Forgets an overlay; harmless when it was not registered. */
export function removeOverlay(overlay: HistoryBackTarget): void {
  const index = stack.indexOf(overlay);
  if (index !== -1) stack.splice(index, 1);
}

/** The overlay opened last that is still open, or `null`. */
export function topOverlay(): HistoryBackTarget | null {
  return stack[stack.length - 1] ?? null;
}

/** How many overlays are open. */
export function overlayCount(): number {
  return stack.length;
}
