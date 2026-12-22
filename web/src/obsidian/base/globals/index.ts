// The global environment a plugin sees before it holds any API object: prototype extensions, DOM
// helpers and global functions. Contract: design/compat/globals-and-dom.md §2-9.
import { moment } from '../moment';
import { assign, type Realm } from './define';
import { installDom } from './dom';
import { installDomEvents } from './dom-events';
import { createFactories, installFactories } from './factories';
import { installLanguage } from './language';
import { installGlobalFunctions } from './net';
import { installShims } from './shims';
// Keyframes + marker class that onNodeInserted relies on.
import './node-inserted.css';

// Kept on the window itself (not in module state) so a second copy of this module, e.g. after a hot
// reload, still sees that the realm is done and does not reset `activeWindow` and friends.
const INSTALLED = Symbol.for('hakdoc.globals-installed');

/**
 * Installs every helper on the given window's prototypes and globals. Idempotent per window. Run it
 * on the main window before any app or plugin code, and on every extra same-origin window or iframe
 * whose document is handed to plugins (prototypes are per realm).
 *
 * Globals owned elsewhere (`app`, `Notice`, `request`, `requestUrl`, `DOMPurify`, `CodeMirror`, the
 * lazy libraries) are not defined here.
 */
export function installGlobals(win: Window = window): void {
  if ((win as unknown as Record<symbol, unknown>)[INSTALLED]) return;
  Object.defineProperty(win, INSTALLED, { value: true });
  const realm = win as Realm;

  installShims(realm);
  installLanguage(realm);
  installDom(realm);
  installFactories(realm, createFactories(realm));
  installDomEvents(realm);
  installGlobalFunctions(realm);

  // The same object the `obsidian` module exports as `moment`.
  assign(realm, 'moment', moment);
}
