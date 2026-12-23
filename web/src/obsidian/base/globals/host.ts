// Everything a page must have before app or plugin code runs: the prototype helpers plus the
// window-level bindings that live in other base modules (globals-and-dom §10-11).
import { installHtmlGlobals } from '../html';
import { applyPlatformBodyClasses } from '../platform';
import { request, requestUrl } from '../request';
import { installGlobals } from './index';

/** Boot calls this once, first. Idempotent. */
export function installHostGlobals(win: Window = window): void {
  installGlobals(win);
  const w = win as unknown as Record<string, unknown>;
  // The same bindings the `obsidian` module exports.
  w.request = request;
  w.requestUrl = requestUrl;
  installHtmlGlobals(win);
  applyPlatformBodyClasses(win.document);
}
