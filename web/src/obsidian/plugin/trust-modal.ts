import type * as I from '../internal';
import { Modal } from '../ui/modal';
import { t } from './strings';

/**
 * Asked once per device when a vault that already contains community plugins is opened and the
 * user has not decided yet (plugin-loader §2.4). Until it is answered no plugin runs and custom
 * CSS stays off; closing it in any way switches custom CSS back on.
 */
export class TrustModal extends Modal {
  constructor(app: I.AppInternal) {
    super(app);
  }

  onOpen(): void {
    const app = this.app as I.AppInternal;
    this.modalEl.addClass('mod-trust-folder');
    this.setTitle(t('trust.title'));
    this.contentEl.createEl('p', { text: t('trust.body') });
    const buttons = this.modalEl.createDiv('modal-button-container');
    const accept = buttons.createEl('button', { cls: 'mod-cta', text: t('trust.accept'), attr: { type: 'button' } });
    accept.addEventListener('click', () => {
      this.close();
      void app.plugins.setEnable(true).then(() => {
        app.setting.open();
        app.setting.openTabById('community-plugins');
      });
    });
    const decline = buttons.createEl('button', { cls: 'mod-cancel', text: t('trust.decline'), attr: { type: 'button' } });
    decline.addEventListener('click', () => {
      // Remembered, so the question is not asked again on this device.
      void app.plugins.setEnable(false);
      this.close();
    });
  }

  onClose(): void {
    (this.app as I.AppInternal).customCss.globallyEnable();
    this.contentEl.empty();
  }
}
