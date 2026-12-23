import type { AppInternal } from '../internal';
import type { UiBuiltins } from './internal';
import { Notice } from './notice';
import { installTooltipHandler } from './tooltip';
import { trackKeyboardInset } from './viewport';

/**
 * ui/'s built-in registrar (boot step 3.8, first of the registrars). Idempotent.
 * - The delegated `[aria-label]` tooltip handler on `body` [GD §12.3].
 * - `--keyboard-height` on `body`, kept in step with the on-screen keyboard [DC §11.2].
 * - `window.Notice`, which plugins use as a bare global [GD §10].
 */
export const registerBuiltins: UiBuiltins = (app: AppInternal): void => {
  const doc = app?.dom?.appContainerEl?.ownerDocument ?? document;
  const win = doc.defaultView ?? window;
  installTooltipHandler(doc.body);
  trackKeyboardInset(win);
  const globals = win as unknown as { Notice?: unknown };
  if (!globals.Notice) globals.Notice = Notice;
};
