import type * as O from 'obsidian';
import { Modal } from '../modal';
import { Setting } from '../setting';
import { t } from '../strings';
import { BaseComponent } from './base';
import { ExtraButtonComponent } from './buttons';
import { DropdownComponent } from './controls';

const SECRET_ID = /^[a-z0-9-]+$/;

/**
 * Lets the user pick one of the stored secrets, or add a new one. The component's value is the
 * secret's **name**; the plugin stores that name and reads the secret itself with
 * `app.secretStorage.getSecret(name)`. Built from a dropdown and an extra button; no DOM of its own.
 */
export class SecretComponent extends BaseComponent implements O.SecretComponent {
  app: O.App;
  /** Lists the stored secret names; the empty value means "none". */
  dropdown: DropdownComponent;
  /** Opens the "add a secret" dialog. */
  addButton: ExtraButtonComponent;
  changeCallback: ((value: string | null) => unknown) | null = null;

  constructor(app: O.App, containerEl: HTMLElement) {
    super();
    this.app = app;
    this.dropdown = new DropdownComponent(containerEl);
    this.dropdown.selectEl.setAttribute('aria-label', t('secretSelect'));
    this.dropdown.onChange((value) => void this.changeCallback?.(value === '' ? null : value));
    // The list can change behind the component's back (another settings tab, another client).
    this.dropdown.selectEl.addEventListener('pointerdown', () => this.refreshOptions());
    this.dropdown.selectEl.addEventListener('focus', () => this.refreshOptions());
    this.addButton = new ExtraButtonComponent(containerEl)
      .setIcon('lucide-plus')
      .setTooltip(t('secretAdd'))
      .onClick(() => this.promptForSecret());
    this.refreshOptions();
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.dropdown.setDisabled(disabled);
    this.addButton.setDisabled(disabled);
    return this;
  }

  /** Selects a secret by name. A name that is not stored (yet) is listed as well, so the choice stays visible. */
  setValue(value: string): this {
    this.refreshOptions(value ?? '');
    return this;
  }

  getValue(): string {
    return this.dropdown.getValue();
  }

  onChange(cb: (value: string | null) => unknown): this {
    this.changeCallback = cb;
    return this;
  }

  private storedIds(): string[] {
    const storage = (this.app as Partial<O.App> | undefined)?.secretStorage;
    try {
      return storage ? storage.listSecrets().slice().sort() : [];
    } catch (error) {
      console.error(error);
      return [];
    }
  }

  private refreshOptions(selected: string = this.dropdown.getValue()): void {
    const ids = this.storedIds();
    if (selected && !ids.includes(selected)) ids.push(selected);
    const select = this.dropdown.selectEl;
    select.empty();
    this.dropdown.addOption('', t('secretNone'));
    for (const id of ids) this.dropdown.addOption(id, id);
    this.dropdown.setValue(selected);
  }

  private promptForSecret(): void {
    const modal = new Modal(this.app);
    modal.setTitle(t('secretAddTitle'));
    let id = '';
    let secret = '';
    const idSetting = new Setting(modal.contentEl)
      .setName(t('secretId'))
      .setDesc(t('secretIdDesc'))
      .addText((text) => {
        text.inputEl.setAttribute('autocapitalize', 'off');
        text.onChange((value) => {
          id = value.trim();
          idSetting.setErrorMessage(null);
        });
      });
    new Setting(modal.contentEl)
      .setName(t('secretValue'))
      .setDesc(t('secretValueDesc'))
      .addText((text) => {
        text.inputEl.type = 'password';
        text.inputEl.setAttribute('autocomplete', 'off');
        text.onChange((value) => {
          secret = value;
        });
      });
    const save = (): void => {
      if (!SECRET_ID.test(id)) {
        idSetting.setErrorMessage(t('secretIdInvalid'));
        return;
      }
      try {
        this.app.secretStorage.setSecret(id, secret);
      } catch (error) {
        idSetting.setErrorMessage(error instanceof Error ? error.message : String(error));
        return;
      }
      modal.close();
      this.refreshOptions(id);
      void this.changeCallback?.(id);
    };
    const buttons = modal.modalEl.createDiv('modal-button-container');
    buttons.createEl('button', { cls: 'mod-cta', text: t('save') }).addEventListener('click', save);
    buttons.createEl('button', { cls: 'mod-cancel', text: t('cancel') }).addEventListener('click', () => modal.close());
    modal.scope.register([], 'Enter', () => {
      save();
      return false;
    });
    modal.open();
    idSetting.controlEl.querySelector('input')?.focus();
  }
}
