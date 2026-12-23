// Renders the declarative setting definitions of a `SettingTab` (typings since 1.13) with the
// public `Setting` / `SettingGroup` building blocks, so a declared tab produces the same rows a
// hand-written `display()` would.
import type * as O from 'obsidian';
import { Setting, SettingGroup } from '../ui/setting';
import { t } from './strings';

/** What the renderer needs from the tab; `SettingTab` provides it. */
export interface DefinitionHost {
  app: O.App;
  getControlBinding(key: string): { value: unknown; onChange: (value: unknown) => unknown };
  refreshDomState(): void;
}

/** One rendered definition: enough to re-evaluate its predicates in place and to tear it down. */
export interface RenderedItem {
  definition: O.SettingDefinitionItem;
  el: HTMLElement;
  /** Re-evaluates `visible` and `disabled`. */
  refresh(): void;
  /** The cleanup a `render` definition returned, if any. */
  cleanup?: () => void;
}

type Predicate = boolean | (() => boolean) | undefined;

function evaluate(predicate: Predicate, fallback: boolean): boolean {
  if (predicate === undefined) return fallback;
  try {
    return typeof predicate === 'function' ? !!predicate() : !!predicate;
  } catch (error) {
    console.error(error);
    return fallback;
  }
}

function isGroup(item: O.SettingDefinitionItem): item is O.SettingDefinitionGroup | O.SettingDefinitionList {
  return (item as { type?: string }).type === 'group' || (item as { type?: string }).type === 'list';
}

function isPage(item: O.SettingDefinitionItem | O.SettingGroupItem): item is O.SettingDefinitionPage {
  return (item as { type?: string }).type === 'page';
}

/** Searchable text of a definition: name, description, aliases. */
export function definitionText(item: O.SettingDefinitionItem | O.SettingGroupItem): string {
  if (isGroup(item as O.SettingDefinitionItem)) return (item as O.SettingDefinitionGroup).heading ?? '';
  const def = item as O.SettingDefinition | O.SettingDefinitionPage;
  const desc = typeof def.desc === 'string' ? def.desc : (def.desc?.textContent ?? '');
  const aliases = (def as O.SettingDefinition).aliases ?? [];
  return [def.name, desc, ...aliases].join(' ');
}

/** Flattens definitions for the settings search index. */
export function collectSearchable(items: O.SettingDefinitionItem[], out: Array<{ name: string; text: string }> = []): Array<{ name: string; text: string }> {
  for (const item of items) {
    if (isGroup(item)) {
      if (evaluate(item.visible, true)) collectSearchable((item.items ?? []) as O.SettingDefinitionItem[], out);
    } else if (isPage(item)) {
      if (evaluate(item.visible, true)) {
        out.push({ name: item.name, text: definitionText(item) });
        if (item.items) collectSearchable(item.items, out);
      }
    } else if (evaluate(item.visible, true) && evaluate(item.searchable, true)) {
      out.push({ name: item.name, text: definitionText(item) });
    }
  }
  return out;
}

function renderControl(host: DefinitionHost, setting: O.Setting, def: O.SettingDefinitionControl): void {
  const control = def.control;
  const binding = host.getControlBinding(control.key);
  const initial = binding.value ?? control.defaultValue;

  const validate = async (value: unknown): Promise<boolean> => {
    if (!control.validate) return true;
    let message: string | void;
    try {
      message = await (control.validate as (value: unknown) => string | void | Promise<string | void>)(value);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    setting.setErrorMessage(message || null);
    return !message;
  };
  const apply = (value: unknown): void => {
    const result = binding.onChange(value);
    // Predicates of other rows may depend on the value just stored.
    if (result instanceof Promise) result.then(() => host.refreshDomState(), (error: unknown) => console.error(error));
    else host.refreshDomState();
  };
  // Without a validator the change is stored synchronously, like a hand-written onChange would.
  const commit = (value: unknown): void => {
    if (!control.validate) apply(value);
    else void validate(value).then((valid) => (valid ? apply(value) : undefined));
  };
  // The stored value may already be invalid; it is reported, never replaced.
  if (control.validate && initial !== undefined && initial !== null) void validate(initial);

  switch (control.type) {
    case 'toggle':
      setting.addToggle((toggle) => toggle.setValue(!!initial).onChange((value) => commit(value)));
      break;
    case 'dropdown':
      setting.addDropdown((dropdown) => {
        dropdown.addOptions(control.options);
        if (initial !== undefined && initial !== null) dropdown.setValue(String(initial));
        dropdown.onChange((value) => commit(value));
      });
      break;
    case 'textarea':
      setting.addTextArea((area) => {
        if (control.placeholder) area.setPlaceholder(control.placeholder);
        if (control.rows) area.inputEl.rows = control.rows;
        area.setValue(initial === undefined || initial === null ? '' : String(initial)).onChange((value) => commit(value));
      });
      break;
    case 'number':
      setting.addText((text) => {
        text.inputEl.type = 'number';
        const numeric = control as O.SettingNumberControl & { min?: number; max?: number; step?: number; placeholder?: string };
        if (numeric.min !== undefined) text.inputEl.min = String(numeric.min);
        if (numeric.max !== undefined) text.inputEl.max = String(numeric.max);
        if (numeric.step !== undefined) text.inputEl.step = String(numeric.step);
        if (numeric.placeholder) text.setPlaceholder(numeric.placeholder);
        text.setValue(initial === undefined || initial === null ? '' : String(initial)).onChange((value) => {
          if (value.trim() === '') return;
          const number = Number(value);
          if (!Number.isNaN(number)) commit(number);
        });
      });
      break;
    case 'slider':
      setting.addSlider((slider) => {
        slider.setLimits(control.min, control.max, control.step);
        if (typeof initial === 'number') slider.setValue(initial);
        slider.setDynamicTooltip().onChange((value) => commit(value));
      });
      break;
    case 'color':
      setting.addColorPicker((color) => {
        if (typeof initial === 'string' && initial) color.setValue(initial);
        color.onChange((value) => commit(value));
      });
      break;
    case 'text':
    case 'file':
    case 'folder':
    case 'secret':
    default:
      // File, folder and secret pickers fall back to a plain text field holding the same stored
      // string (a path, or the name of a secret), which keeps every declared setting editable.
      setting.addText((text) => {
        const placeholder = (control as { placeholder?: string }).placeholder;
        if (placeholder) text.setPlaceholder(placeholder);
        text.setValue(initial === undefined || initial === null ? '' : String(initial)).onChange((value) => commit(value));
      });
  }
}

function renderDefinition(
  host: DefinitionHost,
  setting: O.Setting,
  group: O.SettingGroup | null,
  def: O.SettingDefinition | O.SettingDefinitionPage,
  index: number,
  openPage: (page: O.SettingDefinitionPage) => void,
): RenderedItem {
  setting.setName(def.name);
  if (def.desc) setting.setDesc(def.desc);
  let cleanup: (() => void) | undefined;
  let disabled: Predicate;

  if (isPage(def)) {
    setting.setClass('mod-navigable');
    const value = typeof def.displayValue === 'function' ? def.displayValue() : def.displayValue;
    if (value) setting.controlEl.createSpan({ cls: 'setting-item-display-value', text: value });
    setting.settingEl.setAttr('role', 'button');
    setting.settingEl.setAttr('tabindex', '0');
    const open = (): void => openPage(def);
    setting.settingEl.addEventListener('click', open);
    setting.settingEl.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        open();
      }
    });
  } else if ('control' in def && def.control) {
    renderControl(host, setting, def);
    disabled = def.control.disabled;
  } else if ('render' in def && typeof def.render === 'function') {
    const result = def.render(setting, group as O.SettingGroup);
    if (typeof result === 'function') cleanup = result;
  } else if ('action' in def && typeof def.action === 'function') {
    const action = def.action;
    disabled = def.disabled;
    setting.setClass('mod-navigable');
    setting.settingEl.setAttr('role', 'button');
    setting.settingEl.setAttr('tabindex', '0');
    const run = (): void => {
      if (!evaluate(disabled, false)) action(setting.settingEl, index);
    };
    setting.settingEl.addEventListener('click', run);
    setting.settingEl.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        run();
      }
    });
  }

  const refresh = (): void => {
    setting.settingEl.toggle(evaluate(def.visible, true));
    if (disabled !== undefined) setting.setDisabled(evaluate(disabled, false));
  };
  refresh();
  return { definition: def as O.SettingDefinitionItem, el: setting.settingEl, refresh, cleanup };
}

/**
 * Renders `items` into `containerEl` and returns one record per rendered definition. `openPage` is
 * called when the user activates a page entry.
 */
export function renderDefinitions(
  host: DefinitionHost,
  containerEl: HTMLElement,
  items: O.SettingDefinitionItem[],
  openPage: (page: O.SettingDefinitionPage) => void,
): RenderedItem[] {
  const rendered: RenderedItem[] = [];
  items.forEach((item, index) => {
    if (!isGroup(item)) {
      rendered.push(renderDefinition(host, new Setting(containerEl), null, item, index, openPage));
      return;
    }
    const group = new SettingGroup(containerEl);
    if (item.heading) group.setHeading(item.heading);
    if (item.cls) group.addClass(...item.cls.split(/\s+/).filter(Boolean));
    if (item.type === 'list') group.addClass('mod-list');
    const list = item as O.SettingDefinitionList;
    const children: RenderedItem[] = [];
    let query = '';
    const applyFilter = (): void => {
      const match = item.search?.match;
      (item.items ?? []).forEach((child, childIndex) => {
        const record = children[childIndex];
        if (!record) return;
        const visible = evaluate(child.visible, true);
        const searchable = isPage(child) ? true : evaluate((child as O.SettingDefinition).searchable, true);
        const matches = !match || query === '' || !searchable || isPage(child) || match(child as O.SettingDefinition, query);
        record.el.toggle(visible && matches);
      });
    };
    if (item.search) {
      group.addSearch((search) => {
        if (item.search?.placeholder) search.setPlaceholder(item.search.placeholder);
        search.onChange((value) => {
          query = value;
          applyFilter();
        });
      });
    }
    for (const configure of item.extraButtons ?? []) group.addExtraButton(configure);
    if (list.type === 'list' && list.addItem) {
      const addItem = list.addItem;
      group.addExtraButton((button) => button.setIcon('lucide-plus').setTooltip(addItem.name).onClick(() => addItem.action(button.extraSettingsEl)));
    }
    (item.items ?? []).forEach((child, childIndex) => {
      group.addSetting((setting) => {
        const record = renderDefinition(host, setting, group, child, childIndex, openPage);
        if (list.type === 'list' && list.onDelete) {
          const onDelete = list.onDelete;
          setting.addExtraButton((button) => button.setIcon('lucide-trash-2').setTooltip(t('settings.delete')).onClick(() => onDelete(childIndex)));
        }
        children.push(record);
        rendered.push({ ...record, refresh: () => (record.refresh(), applyFilter()) });
      });
    });
    if (list.type === 'list' && (item.items ?? []).length === 0 && list.emptyState) {
      const emptyEl = group.listEl.createDiv({ cls: 'setting-group-empty' });
      if (typeof list.emptyState === 'string') emptyEl.setText(list.emptyState);
      else emptyEl.appendChild(list.emptyState);
    }
    const groupEl = (group.listEl.parentElement ?? group.listEl) as HTMLElement;
    const refreshGroup = (): void => groupEl.toggle(evaluate(item.visible, true));
    refreshGroup();
    rendered.push({ definition: item, el: groupEl, refresh: refreshGroup });
  });
  return rendered;
}
