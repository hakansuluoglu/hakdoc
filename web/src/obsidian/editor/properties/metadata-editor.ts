// The properties block of a Markdown view (design/compat/dom-and-css.md §5.3): `.metadata-container`
// with one `.metadata-property` per frontmatter key. Values are rendered by the widgets of
// `app.metadataTypeManager` (another owner); a plain text input is used when no widget is
// available. The block edits the note's frontmatter text through the callbacks of its owner.
import type * as O from 'obsidian';
import { Component } from '../../base/component';
import { getFrontMatterInfo } from '../../base/frontmatter';
import { parseYaml, stringifyYaml } from '../../base/yaml';
import { getIcon, setIcon } from '../../icons/icons';
import { anyPhase } from '../../internal';
import type { MetadataTypeManager, PropertyTypeWidget } from '../../metadata/internal';
import { Menu } from '../../ui/menu';
import { t, type StringKey } from '../strings';

/** What the block needs from the view that shows it. */
export interface MetadataEditorOwner {
  app: O.App;
  readonly file: O.TFile | null;
  /** The note's current text. */
  getText(): string;
  /** Replaces `[from, to)` of the note's text (the frontmatter block) with `insert`. */
  replaceText(from: number, to: number, insert: string): void;
  /** Moves focus into the note body. */
  focusBody(): void;
}

interface PropertyRow {
  key: string;
  el: HTMLElement;
  keyInputEl: HTMLInputElement;
  valueEl: HTMLElement;
  /** What the widget's `render` returned, if it is something with a `focus` method. */
  rendered: { focus?(mode?: unknown): void } | null;
}

const USER_TYPES = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime'] as const;

function typeIcon(type: string): string {
  switch (type) {
    case 'multitext':
      return 'lucide-list';
    case 'number':
      return 'lucide-binary';
    case 'checkbox':
      return 'lucide-check-square';
    case 'date':
      return 'lucide-calendar';
    case 'datetime':
      return 'lucide-clock';
    case 'tags':
      return 'lucide-tags';
    case 'aliases':
      return 'lucide-forward';
    default:
      return 'lucide-text';
  }
}

function inferType(value: unknown): string {
  if (typeof value == 'boolean') return 'checkbox';
  if (typeof value == 'number') return 'number';
  if (Array.isArray(value)) return 'multitext';
  if (typeof value == 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'date';
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return 'datetime';
  }
  return 'text';
}

export class MetadataEditor extends Component {
  app: O.App;
  owner: MetadataEditorOwner;
  containerEl: HTMLElement;
  errorEl: HTMLElement;
  headingEl: HTMLElement;
  contentEl: HTMLElement;
  propertyListEl: HTMLElement;
  addPropertyButtonEl: HTMLElement;
  /** The parsed frontmatter, key order as in the note. */
  properties: Record<string, unknown> = {};
  rendered: PropertyRow[] = [];
  collapsed = false;
  /** The frontmatter could not be parsed; it is then edited as text. */
  hasError = false;
  /** The YAML text the block was last synchronised with. */
  private lastYaml: string | null = null;

  constructor(owner: MetadataEditorOwner) {
    super();
    this.owner = owner;
    this.app = owner.app;
    this.containerEl = createDiv({ cls: 'metadata-container', attr: { tabindex: '-1', 'data-property-count': '0' } });
    this.errorEl = this.containerEl.createDiv({ cls: 'metadata-error-container' });
    this.errorEl.hide();
    this.headingEl = this.containerEl.createDiv({ cls: 'metadata-properties-heading', attr: { tabindex: '0', role: 'button', 'aria-expanded': 'true' } });
    const indicator = this.headingEl.createDiv({ cls: 'collapse-indicator collapse-icon' });
    const triangle = getIcon('right-triangle');
    if (triangle) indicator.appendChild(triangle);
    this.headingEl.createDiv({ cls: 'metadata-properties-title', text: t('properties.title') });
    this.contentEl = this.containerEl.createDiv({ cls: 'metadata-content' });
    this.propertyListEl = this.contentEl.createDiv({ cls: 'metadata-properties' });
    this.addPropertyButtonEl = this.contentEl.createDiv({ cls: 'metadata-add-button text-icon-button', attr: { tabindex: '0', role: 'button' } });
    setIcon(this.addPropertyButtonEl.createSpan({ cls: 'text-button-icon' }), 'lucide-plus');
    this.addPropertyButtonEl.createSpan({ cls: 'text-button-label', text: t('properties.add') });

    const activate = (el: HTMLElement, run: () => void): void => {
      el.addEventListener('click', run);
      el.addEventListener('keydown', (evt) => {
        if (evt.key == 'Enter' || evt.key == ' ') {
          evt.preventDefault();
          run();
        }
      });
    };
    activate(this.headingEl, () => this.toggleCollapse());
    activate(this.addPropertyButtonEl, () => this.addProperty());
  }

  private get typeManager(): MetadataTypeManager | undefined {
    return (this.app as unknown as { metadataTypeManager?: MetadataTypeManager }).metadataTypeManager;
  }

  // --- Synchronising with the note text -----------------------------------------------------------

  /** Re-reads the frontmatter of `text`; the rows are rebuilt only when the YAML changed. */
  synchronize(text: string): void {
    const info = getFrontMatterInfo(text);
    const yaml = info.exists ? info.frontmatter : '';
    if (yaml === this.lastYaml) return;
    this.lastYaml = yaml;
    let parsed: unknown = {};
    let error = false;
    if (yaml.trim()) {
      try {
        parsed = parseYaml(yaml);
      } catch {
        error = true;
      }
      if (!error && (parsed == null || typeof parsed != 'object' || Array.isArray(parsed))) error = parsed != null;
    }
    this.hasError = error;
    this.properties = error || parsed == null ? {} : { ...(parsed as Record<string, unknown>) };
    this.containerEl.toggleClass('mod-error', error);
    this.errorEl.toggle(error);
    this.errorEl.setText(error ? t('properties.error') : '');
    this.contentEl.toggle(!error && !this.collapsed);
    this.render();
  }

  /** Writes `properties` back as the note's frontmatter. */
  private save(): void {
    const text = this.owner.getText();
    const info = getFrontMatterInfo(text);
    const keys = Object.keys(this.properties);
    let yaml = '';
    if (keys.length) {
      yaml = stringifyYaml(this.properties);
      if (!yaml.endsWith('\n')) yaml += '\n';
    }
    this.lastYaml = yaml;
    if (info.exists) {
      // An emptied block is removed together with its fences.
      if (!keys.length) this.owner.replaceText(0, info.contentStart, '');
      else this.owner.replaceText(info.from, info.to, yaml);
    } else if (keys.length) {
      this.owner.replaceText(0, 0, `---\n${yaml}---\n`);
    }
    this.containerEl.setAttribute('data-property-count', String(keys.length));
  }

  // --- Rendering -----------------------------------------------------------------------------------

  private widgetFor(key: string, value: unknown): PropertyTypeWidget | null {
    const manager = this.typeManager;
    if (!manager) return null;
    try {
      const info = manager.getTypeInfo(key, value);
      return info?.expected ?? info?.inferred ?? null;
    } catch {
      return manager.registeredTypeWidgets?.[inferType(value)] ?? null;
    }
  }

  render(): void {
    const focusedKey = (activeDocument.activeElement as HTMLElement | null)?.closest?.('.metadata-property')?.getAttribute('data-property-key');
    this.propertyListEl.empty();
    this.rendered = [];
    const keys = Object.keys(this.properties);
    this.containerEl.setAttribute('data-property-count', String(keys.length));
    for (const key of keys) this.rendered.push(this.renderProperty(key, this.properties[key]));
    if (focusedKey != null) this.rendered.find((row) => row.key == focusedKey)?.rendered?.focus?.();
  }

  private renderProperty(key: string, value: unknown): PropertyRow {
    const el = this.propertyListEl.createDiv({ cls: 'metadata-property', attr: { tabindex: '0', 'data-property-key': key } });
    const widget = this.widgetFor(key, value);
    const type = widget?.type ?? inferType(value);

    const keyEl = el.createDiv({ cls: 'metadata-property-key' });
    const iconEl = keyEl.createSpan({ cls: 'metadata-property-icon', attr: { role: 'button', tabindex: '0', 'aria-label': t('properties.property-type') } });
    setIcon(iconEl, widget?.icon ?? typeIcon(type));
    const keyInputEl = keyEl.createEl('input', {
      cls: 'metadata-property-key-input',
      attr: { type: 'text', autocapitalize: 'none', enterkeyhint: 'next', 'aria-label': t('properties.name-placeholder'), placeholder: t('properties.name-placeholder') },
    });
    keyInputEl.value = key;
    const valueEl = el.createDiv({ cls: 'metadata-property-value', attr: { 'data-property-type': type } });
    const row: PropertyRow = { key, el, keyInputEl, valueEl, rendered: null };

    const openMenu = (evt: MouseEvent | KeyboardEvent): void => {
      evt.preventDefault();
      this.showPropertyMenu(row, evt);
    };
    iconEl.addEventListener('click', openMenu);
    iconEl.addEventListener('keydown', (evt) => {
      if (evt.key == 'Enter' || evt.key == ' ') openMenu(evt);
    });
    el.addEventListener('contextmenu', (evt) => {
      if ((evt.target as HTMLElement).closest('.metadata-property-value')) return;
      openMenu(evt);
    });

    keyInputEl.addEventListener('blur', () => this.renameProperty(row, keyInputEl.value.trim()));
    keyInputEl.addEventListener('keydown', (evt) => {
      if (evt.key == 'Enter') {
        evt.preventDefault();
        const renamed = keyInputEl.value.trim();
        this.renameProperty(row, renamed);
        this.focusValue(renamed || row.key);
      } else if (evt.key == 'Escape') {
        keyInputEl.value = row.key;
        keyInputEl.blur();
      } else if (evt.key == 'Backspace' && keyInputEl.value == '' && this.properties[row.key] == null) {
        evt.preventDefault();
        this.removeProperty(row.key);
      }
    });

    this.renderValue(row, widget, value);
    return row;
  }

  private renderValue(row: PropertyRow, widget: PropertyTypeWidget | null, value: unknown): void {
    const onChange = (next: unknown): void => {
      this.properties[row.key] = next;
      this.save();
    };
    if (widget) {
      try {
        // The context a widget gets: where the value lives and how to report a change.
        const result = widget.render(row.valueEl, value, {
          app: this.app,
          key: row.key,
          onChange,
          blur: () => this.owner.focusBody(),
          sourcePath: this.owner.file?.path ?? '',
          metadataEditor: this,
        });
        row.rendered = result && typeof result == 'object' ? (result as PropertyRow['rendered']) : null;
        return;
      } catch (error) {
        if ((error as Error | undefined)?.name != 'NotImplementedError') console.error(error);
        row.valueEl.empty();
      }
    }
    this.renderFallback(row, value, onChange);
  }

  /** A minimal editor for a value when no type widget is available. */
  private renderFallback(row: PropertyRow, value: unknown, onChange: (value: unknown) => void): void {
    if (typeof value == 'boolean') {
      const input = row.valueEl.createEl('input', { cls: 'metadata-input-checkbox', attr: { type: 'checkbox', 'aria-label': row.key } });
      input.checked = value;
      input.addEventListener('change', () => onChange(input.checked));
      row.rendered = { focus: () => input.focus() };
      return;
    }
    const input = row.valueEl.createDiv({
      cls: 'metadata-input-longtext',
      attr: { contenteditable: 'true', tabindex: '0', placeholder: t('properties.empty-value'), role: 'textbox', 'aria-label': row.key },
    });
    const original = value;
    input.setText(Array.isArray(value) ? value.join(', ') : value == null ? '' : typeof value == 'object' ? JSON.stringify(value) : String(value));
    const commit = (): void => {
      const text = input.textContent ?? '';
      let next: unknown = text;
      if (Array.isArray(original)) next = text.split(',').map((part) => part.trim()).filter(Boolean);
      else if (typeof original == 'number' && text.trim() != '' && !Number.isNaN(Number(text))) next = Number(text);
      else if (text == '') next = null;
      if (JSON.stringify(next) !== JSON.stringify(this.properties[row.key] ?? null)) onChange(next);
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (evt) => {
      if (evt.key == 'Enter' && !evt.shiftKey) {
        evt.preventDefault();
        commit();
        this.focusNextProperty(row.key);
      } else if (evt.key == 'Escape') {
        input.blur();
      }
    });
    row.rendered = { focus: () => input.focus() };
  }

  // --- Actions --------------------------------------------------------------------------------------

  private showPropertyMenu(row: PropertyRow, evt: MouseEvent | KeyboardEvent): void {
    let menu: O.Menu;
    try {
      menu = new Menu();
    } catch {
      return;
    }
    try {
      const manager = this.typeManager;
      for (const type of USER_TYPES) {
        const widget = manager?.registeredTypeWidgets?.[type];
        menu.addItem((item) =>
          item
            .setSection('type')
            .setTitle(widget?.name?.() ?? t(`properties.type.${type}` as StringKey))
            .setIcon(widget?.icon ?? typeIcon(type))
            .setChecked(row.valueEl.getAttribute('data-property-type') == type)
            .onClick(() => {
              void manager?.setType?.(row.key, type);
              this.lastYaml = null;
              this.synchronize(this.owner.getText());
            }),
        );
      }
      menu.addItem((item) => item.setSection('danger').setTitle(t('properties.remove')).setIcon('lucide-trash-2').onClick(() => this.removeProperty(row.key)));
      anyPhase(this.app.workspace)?.trigger?.('property-menu', menu, [row.key], 'metadata-editor');
      if (evt instanceof MouseEvent) menu.showAtMouseEvent(evt);
      else {
        const rect = row.el.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom });
      }
    } catch (error) {
      console.error(error);
    }
  }

  private renameProperty(row: PropertyRow, name: string): void {
    if (name == row.key || !Object.prototype.hasOwnProperty.call(this.properties, row.key)) return;
    if (!name) {
      row.keyInputEl.value = row.key;
      return;
    }
    if (Object.prototype.hasOwnProperty.call(this.properties, name)) {
      // A key can exist once.
      row.keyInputEl.value = row.key;
      return;
    }
    // Rebuild the object so that the key keeps its position.
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this.properties)) next[key == row.key ? name : key] = value;
    this.properties = next;
    this.save();
    this.render();
  }

  removeProperty(key: string): void {
    if (!Object.prototype.hasOwnProperty.call(this.properties, key)) return;
    const index = Object.keys(this.properties).indexOf(key);
    delete this.properties[key];
    this.save();
    this.render();
    const neighbour = this.rendered[Math.min(index, this.rendered.length - 1)];
    if (neighbour) neighbour.el.focus();
    else this.addPropertyButtonEl.focus();
  }

  /** Adds an empty property and puts the cursor into its name. */
  addProperty(): void {
    if (this.hasError) return;
    if (this.collapsed) this.toggleCollapse();
    let name = '';
    for (let n = 0; Object.prototype.hasOwnProperty.call(this.properties, name) || name == ''; n++) name = n == 0 ? 'property' : `property ${n}`;
    this.properties[name] = null;
    this.save();
    this.render();
    const row = this.rendered[this.rendered.length - 1];
    if (row) {
      row.keyInputEl.focus();
      row.keyInputEl.select();
    }
  }

  private focusValue(key: string): void {
    const row = this.rendered.find((r) => r.key == key);
    if (row?.rendered?.focus) row.rendered.focus();
    else (row?.valueEl.querySelector('[contenteditable], input, [tabindex]') as HTMLElement | null)?.focus();
  }

  private focusNextProperty(key: string): void {
    const index = this.rendered.findIndex((r) => r.key == key);
    const next = this.rendered[index + 1];
    if (next) this.focusValue(next.key);
    else this.addPropertyButtonEl.focus();
  }

  /** Focuses the first property (or the add button); returns whether something took focus. */
  focus(): boolean {
    if (this.collapsed || this.hasError || !this.containerEl.isShown()) return false;
    const first = this.rendered[0];
    if (first) this.focusValue(first.key);
    else this.addPropertyButtonEl.focus();
    return true;
  }

  toggleCollapse(collapsed: boolean = !this.collapsed): void {
    this.collapsed = collapsed;
    this.containerEl.toggleClass('is-collapsed', collapsed);
    this.headingEl.setAttribute('aria-expanded', String(!collapsed));
    this.headingEl.querySelector('.collapse-indicator')?.classList.toggle('is-collapsed', collapsed);
    this.contentEl.toggle(!collapsed && !this.hasError);
  }

  /** Forgets the note the block was showing. */
  clear(): void {
    this.lastYaml = null;
    this.properties = {};
    this.hasError = false;
    this.render();
  }
}
