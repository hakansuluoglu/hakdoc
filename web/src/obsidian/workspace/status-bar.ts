import type { AppInternal } from '../internal';
import type * as I from './internal';

/**
 * `app.statusBar` (plugin-loader §5.3, §6.9; dom-and-css §3.5). The element is App's; on the mobile
 * profile it stays in the DOM and is not displayed, which is the stylesheet's doing, not ours.
 */
export class StatusBar implements I.StatusBar {
  app: AppInternal;
  containerEl: HTMLElement;

  constructor(app: AppInternal, containerEl: HTMLElement) {
    this.app = app;
    this.containerEl = containerEl;
  }

  registerStatusBarItem(): HTMLElement {
    return this.containerEl.createDiv('status-bar-item');
  }
}
