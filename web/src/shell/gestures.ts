// Page-level gestures an app frame must not have: pinch zoom of the whole layout and the zoom on
// double tap. The stylesheet does most of it (`touch-action`, `overscroll-behavior`, shell.css);
// this covers Safari, which also zooms through its own `gesture*` events.

/** Cancels Safari's pinch gesture on the page. Returns the function that removes the listeners. */
export function installGestureGuards(win: Window = window): () => void {
  const doc = win.document;
  const cancel = (evt: Event): void => {
    if (evt.cancelable) evt.preventDefault();
  };
  const names = ['gesturestart', 'gesturechange', 'gestureend'];
  for (const name of names) doc.addEventListener(name, cancel, { passive: false });
  return () => {
    for (const name of names) doc.removeEventListener(name, cancel);
  };
}
