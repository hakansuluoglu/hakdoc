// The browser's own context menu must never cover the app's. A `contextmenu` that no app handler
// took (default not prevented) is cancelled here, except where the browser's menu is the right
// one: in native text fields and editors (spelling suggestions, paste), on selected text (copy,
// look up) and when Shift is held (the usual way to ask for the browser's menu on purpose).

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date', 'datetime-local', 'month', 'time', 'week', '']);

/** Whether the element is, or sits inside, something the browser edits text in. */
export function isNativeTextField(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const field = target.closest('input, textarea, select, [contenteditable]');
  if (!field) return false;
  if (field instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has((field.getAttribute('type') ?? '').toLowerCase());
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) return true;
  const editable = field.getAttribute('contenteditable');
  return editable !== 'false';
}

/** Whether the point of the event lies on text the user has selected. */
function isOnSelection(evt: MouseEvent, win: Window): boolean {
  const selection = win.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  const target = evt.target;
  if (!(target instanceof Node) || !selection.containsNode(target, true)) return false;
  for (let i = 0; i < selection.rangeCount; i++) {
    for (const rect of Array.from(selection.getRangeAt(i).getClientRects())) {
      if (evt.clientX >= rect.left - 2 && evt.clientX <= rect.right + 2 && evt.clientY >= rect.top - 2 && evt.clientY <= rect.bottom + 2) return true;
    }
  }
  return false;
}

/** Cancels unhandled `contextmenu` events outside text. Returns the function that removes the listener. */
export function installContextMenuGuard(win: Window = window): () => void {
  const onContextMenu = (evt: MouseEvent): void => {
    // A synthesised event (long press) brings up no browser menu; whether an app handler took it
    // is what the long-press code wants to read from `defaultPrevented`.
    if (!evt.isTrusted || evt.defaultPrevented) return;
    if (evt.shiftKey || isNativeTextField(evt.target) || isOnSelection(evt, win)) return;
    evt.preventDefault();
  };
  // Bubble phase on the window: every handler of the app and of plugins has had its turn.
  win.addEventListener('contextmenu', onContextMenu);
  return () => win.removeEventListener('contextmenu', onContextMenu);
}
