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

/**
 * A file dragged from the desktop and dropped where nothing takes it would make the browser open
 * the file in place of the app. This refuses such a drop at the window, after every drop target
 * (the file tree, the editor) has had its turn: a target that handled the event has already called
 * `preventDefault`. Returns the function that removes the listeners.
 */
export function installFileDropGuard(win: Window = window): () => void {
  const carriesFiles = (evt: DragEvent): boolean => Array.from(evt.dataTransfer?.types ?? []).includes('Files');
  const onDragOver = (evt: DragEvent): void => {
    if (evt.defaultPrevented || !carriesFiles(evt)) return;
    evt.preventDefault();
    if (evt.dataTransfer) evt.dataTransfer.dropEffect = 'none';
  };
  const onDrop = (evt: DragEvent): void => {
    if (!evt.defaultPrevented && carriesFiles(evt)) evt.preventDefault();
  };
  win.addEventListener('dragover', onDragOver);
  win.addEventListener('drop', onDrop);
  return () => {
    win.removeEventListener('dragover', onDragOver);
    win.removeEventListener('drop', onDrop);
  };
}
