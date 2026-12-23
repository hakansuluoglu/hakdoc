import { afterEach, describe, expect, it, vi } from 'vitest';
import { ButtonComponent } from './components/buttons';
import { ToggleComponent } from './components/controls';
import { TextComponent } from './components/text';
import { Setting, SettingGroup } from './setting';
import { tree } from './testing';

afterEach(() => {
  document.body.empty();
});

describe('Setting', () => {
  it('builds the row of DC §7.4 with every part present from the start', () => {
    const setting = new Setting(document.body);
    expect(tree(setting.settingEl)).toBe(
      ['div.setting-item', '  div.setting-item-info', '    div.setting-item-name', '    div.setting-item-description', '  div.setting-item-control'].join('\n'),
    );
    expect(setting.settingEl.getAttribute('tabindex')).toBe('-1');
    expect(setting.settingEl.parentElement).toBe(document.body);
    expect(setting.infoEl.className).toBe('setting-item-info');
    expect(setting.components).toEqual([]);
    expect(setting.errorEl).toBeNull();
  });

  it('name and description take text or a fragment', () => {
    const setting = new Setting(document.body).setName('<b>Name</b>').setDesc('Plain');
    expect(setting.nameEl.textContent).toBe('<b>Name</b>');
    expect(setting.nameEl.children.length).toBe(0);
    const fragment = createFragment((f) => {
      f.appendText('See ');
      f.createEl('a', { text: 'docs', href: 'https://example.com' });
    });
    setting.setDesc(fragment);
    expect(setting.descEl.innerHTML).toBe('See <a href="https://example.com">docs</a>');
    setting.setName(createFragment((f) => f.createEl('strong', { text: 'bar' })));
    expect(setting.nameEl.innerHTML).toBe('<strong>bar</strong>');
    setting.setDesc('again');
    expect(setting.descEl.innerHTML).toBe('again');
  });

  it('heading, classes, tooltip and then()', () => {
    const setting = new Setting(document.body);
    expect(setting.setHeading().setClass('one two').setTooltip('Hint', { delay: 10 })).toBe(setting);
    expect(setting.settingEl.className).toBe('setting-item setting-item-heading one two');
    // A heading keeps the same four children.
    expect(setting.settingEl.querySelectorAll('.setting-item-info, .setting-item-name, .setting-item-description, .setting-item-control').length).toBe(4);
    expect(setting.nameEl.getAttribute('aria-label')).toBe('Hint');
    expect(setting.nameEl.getAttribute('data-tooltip-delay')).toBe('10');
    const seen: unknown[] = [];
    expect(setting.then((s) => seen.push(s))).toBe(setting);
    expect(seen).toEqual([setting]);
  });

  it('adds every component kind into the control element and records it', () => {
    const setting = new Setting(document.body);
    const kinds: string[] = [];
    setting
      .addButton((c) => kinds.push(c.constructor.name))
      .addExtraButton((c) => kinds.push(c.constructor.name))
      .addToggle((c) => kinds.push(c.constructor.name))
      .addText((c) => kinds.push(c.constructor.name))
      .addSearch((c) => kinds.push(c.constructor.name))
      .addTextArea((c) => kinds.push(c.constructor.name))
      .addMomentFormat((c) => kinds.push(c.constructor.name))
      .addDropdown((c) => kinds.push(c.constructor.name))
      .addColorPicker((c) => kinds.push(c.constructor.name))
      .addProgressBar((c) => kinds.push(c.constructor.name))
      .addSlider((c) => kinds.push(c.constructor.name));
    expect(kinds).toEqual([
      'ButtonComponent',
      'ExtraButtonComponent',
      'ToggleComponent',
      'TextComponent',
      'SearchComponent',
      'TextAreaComponent',
      'MomentFormatComponent',
      'DropdownComponent',
      'ColorComponent',
      'ProgressBarComponent',
      'SliderComponent',
    ]);
    expect(setting.components.length).toBe(11);
    expect(setting.settingEl.classList.contains('mod-toggle')).toBe(true);
    expect(Array.from(setting.controlEl.children, (el) => el.tagName.toLowerCase() + (el.className ? '.' + el.className.split(' ').join('.') : ''))).toEqual([
      'button',
      'div.clickable-icon.extra-setting-button',
      'label.checkbox-container',
      'input',
      'div.search-input-container',
      'textarea',
      'input',
      'select.dropdown',
      'input',
      'div.setting-progress-bar',
      'span.slider-value',
      'input.slider',
    ]);
  });

  it('addComponent takes whatever the callback builds in the control element', () => {
    const setting = new Setting(document.body);
    let built: TextComponent | null = null;
    setting.addComponent((el) => {
      expect(el).toBe(setting.controlEl);
      built = new TextComponent(el);
      return built;
    });
    expect(setting.components).toEqual([built]);
  });

  it('setDisabled reaches the row and every component; clear() empties the controls', () => {
    const setting = new Setting(document.body);
    let button!: ButtonComponent;
    let toggle!: ToggleComponent;
    setting.addButton((c) => (button = c as ButtonComponent)).addToggle((c) => (toggle = c as ToggleComponent));
    setting.setDisabled(true);
    expect(setting.settingEl.classList.contains('is-disabled')).toBe(true);
    expect(button.buttonEl.disabled).toBe(true);
    expect(toggle.disabled).toBe(true);
    setting.setDisabled(false);
    expect(setting.settingEl.classList.contains('is-disabled')).toBe(false);
    expect(button.buttonEl.disabled).toBe(false);
    expect(setting.clear()).toBe(setting);
    expect(setting.controlEl.childElementCount).toBe(0);
    expect(setting.components).toEqual([]);
  });

  it('setErrorMessage shows and clears a validation error', () => {
    const setting = new Setting(document.body);
    setting.setErrorMessage('Too short');
    expect(setting.settingEl.classList.contains('is-invalid')).toBe(true);
    expect(setting.errorEl?.textContent).toBe('Too short');
    setting.setErrorMessage('Still short');
    expect(setting.settingEl.querySelectorAll('.setting-item-error').length).toBe(1);
    setting.setErrorMessage(null);
    expect(setting.settingEl.classList.contains('is-invalid')).toBe(false);
    expect(setting.errorEl).toBeNull();
    expect(setting.settingEl.querySelector('.setting-item-error')).toBeNull();
  });

  it('a typical plugin settings tab renders and reacts', () => {
    // The shape nearly every community plugin's display() has.
    const containerEl = document.body.createDiv('vertical-tab-content');
    const settings = { enabled: false, folder: 'Notes', mode: 'a' };
    const save = vi.fn();
    containerEl.empty();
    containerEl.createEl('h2', { text: 'My plugin' });
    new Setting(containerEl)
      .setName('Enabled')
      .setDesc('Turn the feature on.')
      .addToggle((toggle) =>
        toggle.setValue(settings.enabled).onChange(async (value) => {
          settings.enabled = value;
          save();
        }),
      );
    new Setting(containerEl).setName('Folder').addText((text) =>
      text
        .setPlaceholder('Folder')
        .setValue(settings.folder)
        .onChange((value) => {
          settings.folder = value;
          save();
        }),
    );
    new Setting(containerEl).setName('Mode').addDropdown((dropdown) =>
      dropdown
        .addOptions({ a: 'A', b: 'B' })
        .setValue(settings.mode)
        .onChange((value) => {
          settings.mode = value;
          save();
        }),
    );
    // Programmatic setValue during display() must not have saved anything.
    expect(save).not.toHaveBeenCalled();
    expect(containerEl.querySelectorAll(':scope > .setting-item').length).toBe(3);

    (containerEl.querySelector('.checkbox-container') as HTMLElement).click();
    const text = containerEl.querySelector('input[type="text"]') as HTMLInputElement;
    text.value = 'Inbox';
    text.dispatchEvent(new Event('input'));
    const select = containerEl.querySelector('select') as HTMLSelectElement;
    select.value = 'b';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(settings).toEqual({ enabled: true, folder: 'Inbox', mode: 'b' });
    expect(save).toHaveBeenCalledTimes(3);
  });
});

describe('SettingGroup', () => {
  it('group > heading row? + search + items', () => {
    const group = new SettingGroup(document.body);
    expect(tree(group.groupEl)).toBe('div.setting-group\n  div.setting-group-search\n  div.setting-items');
    expect(group.listEl.className).toBe('setting-items');

    expect(group.setHeading('Appearance').addClass('mod-list', 'a b')).toBe(group);
    expect(group.groupEl.className).toBe('setting-group mod-list a b');
    const heading = group.groupEl.firstElementChild as HTMLElement;
    expect(heading.className).toBe('setting-item setting-item-heading');
    expect(heading.querySelector('.setting-item-name')?.textContent).toBe('Appearance');

    let rows = 0;
    group.addSetting((setting) => {
      rows += 1;
      setting.setName('Row');
      expect(setting.settingEl.parentElement).toBe(group.listEl);
    });
    expect(rows).toBe(1);

    group.addSearch((search) => search.setPlaceholder('Filter'));
    group.addExtraButton((button) => button.setIcon('lucide-plus'));
    expect(Array.from(group.groupEl.children, (el) => el.className)).toEqual(['setting-item setting-item-heading', 'setting-group-search', 'setting-items']);
    expect(group.groupEl.querySelector('.setting-group-search .search-input-container input')).not.toBeNull();
    expect(heading.querySelector('.setting-item-control .extra-setting-button')).not.toBeNull();
    // A second heading call renames, it does not add a row.
    group.setHeading(createFragment((f) => f.createEl('em', { text: 'New' })));
    expect(group.groupEl.querySelectorAll(':scope > .setting-item-heading').length).toBe(1);
    expect(heading.querySelector('.setting-item-name')?.innerHTML).toBe('<em>New</em>');
  });
});
