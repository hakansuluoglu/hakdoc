// The graph's settings panel (class names: design/compat/dom-and-css.md §4 and the observed
// `graph-controls*` / `graph-color-*` names): Filters, Groups, Display, Forces.
import { ColorComponent, Setting, setIcon } from '@obsidian';
import type { GraphOptions, LocalOptions } from './options';
import { hexToRgb, LIMITS, rgbToHex } from './options';
import { t, type StringKey } from './strings';
import { controlButton, type GraphViewBase } from './view';

export interface ControlsHandle {
  /** Rebuilds the panel from the view's options (they were replaced or reset). */
  refresh(): void;
}

type BooleanKey = { [K in keyof GraphOptions]: GraphOptions[K] extends boolean ? K : never }[keyof GraphOptions];
type NumberKey = Exclude<{ [K in keyof GraphOptions]: GraphOptions[K] extends number ? K : never }[keyof GraphOptions], 'scale'>;
type SectionKey = 'collapse-filter' | 'collapse-color-groups' | 'collapse-display' | 'collapse-forces';

let ids = 0;

/** A colour that is easy to tell from the previous groups' colours. */
function nextGroupColor(index: number): number {
  const palette = [0xe05252, 0x4f9d69, 0x4a82d9, 0xd9a03f, 0x9b6bd6, 0x3fb3b3, 0xd96fa8, 0x8a8f98];
  return palette[index % palette.length] as number;
}

export function buildControls(view: GraphViewBase, parent: HTMLElement): ControlsHandle {
  const openEl = controlButton(parent, 'mod-open', 'lucide-settings', t('controls.open'), () => setClosed(false));
  controlButton(parent, 'mod-fit', 'lucide-scan', t('controls.fit'), () => view.fit(true));
  const panelEl = parent.createDiv({ cls: 'graph-controls', attr: { 'data-ignore-swipe': 'true' } });

  // On the phone the panel would cover most of the graph: it starts closed there, and opening it
  // is a matter of the moment, not a setting that other devices should pick up.
  const phone = document.body.hasClass('is-phone');
  let closedOnPhone = true;
  const isClosed = (): boolean => (phone ? closedOnPhone : view.options.close);
  const setClosed = (closed: boolean): void => {
    if (phone) closedOnPhone = closed;
    else {
      view.options.close = closed;
      view.persist();
    }
    panelEl.toggleClass('is-close', closed);
    openEl.toggle(closed);
    (closed ? openEl : (panelEl.querySelector<HTMLElement>('.graph-controls-button.mod-close') ?? panelEl)).focus({ preventScroll: true });
  };

  const section = (modifier: string, title: StringKey, key: SectionKey, fill: (el: HTMLElement) => void): void => {
    const sectionEl = panelEl.createDiv(`tree-item graph-control-section ${modifier}`);
    const selfEl = sectionEl.createDiv({ cls: 'tree-item-self mod-collapsible', attr: { role: 'button', tabindex: '0' } });
    const iconEl = selfEl.createDiv('tree-item-icon collapse-icon');
    setIcon(iconEl, 'right-triangle');
    selfEl.createDiv('tree-item-inner').createEl('header', { cls: 'graph-control-section-header', text: t(title) });
    const childrenEl = sectionEl.createDiv('tree-item-children');
    childrenEl.id = `graph-section-${++ids}`;
    selfEl.setAttribute('aria-controls', childrenEl.id);
    const apply = (): void => {
      const collapsed = view.options[key];
      sectionEl.toggleClass('is-collapsed', collapsed);
      iconEl.toggleClass('is-collapsed', collapsed);
      selfEl.setAttribute('aria-expanded', String(!collapsed));
    };
    const toggle = (): void => {
      view.options[key] = !view.options[key];
      apply();
      view.persist();
    };
    selfEl.addEventListener('click', toggle);
    selfEl.addEventListener('keydown', (evt) => {
      if (evt.key !== 'Enter' && evt.key !== ' ') return;
      evt.preventDefault();
      toggle();
    });
    apply();
    fill(childrenEl);
  };

  const toggleRow = (el: HTMLElement, label: StringKey, get: () => boolean, set: (value: boolean) => void): void => {
    new Setting(el).setName(t(label)).setClass('mod-toggle').addToggle((toggle) => {
      toggle.toggleEl.setAttribute('aria-label', t(label));
      toggle.setValue(get()).onChange(set);
    });
  };
  const optionToggle = (el: HTMLElement, label: StringKey, key: BooleanKey, changed: () => void): void =>
    toggleRow(el, label, () => view.options[key], (value) => {
      view.options[key] = value;
      changed();
    });
  const sliderRow = (el: HTMLElement, label: StringKey, limits: readonly [number, number, number], get: () => number, set: (value: number) => void): void => {
    new Setting(el).setName(t(label)).setClass('mod-slider').addSlider((slider) => {
      slider.sliderEl.setAttribute('aria-label', t(label));
      // The graph answers while the handle is dragged, not only when it is let go.
      slider.setLimits(limits[0], limits[1], limits[2]).setValue(get()).setInstant(true).onChange(set);
    });
  };
  const optionSlider = (el: HTMLElement, label: StringKey, key: NumberKey, changed: () => void): void =>
    sliderRow(el, label, LIMITS[key], () => view.options[key], (value) => {
      view.options[key] = value;
      changed();
    });
  const localToggle = (el: HTMLElement, label: StringKey, key: Exclude<keyof LocalOptions, 'localJumps'>): void =>
    toggleRow(el, label, () => (view.local as LocalOptions)[key], (value) => {
      (view.local as LocalOptions)[key] = value;
      view.onFilterChange();
    });

  const renderGroups = (containerEl: HTMLElement): void => {
    containerEl.empty();
    view.options.colorGroups.forEach((group, index) => {
      const rowEl = containerEl.createDiv('graph-color-group');
      const queryEl = rowEl.createEl('input', { type: 'text', attr: { placeholder: t('group.query'), spellcheck: 'false', dir: 'auto', autocapitalize: 'off' } });
      queryEl.setAttribute('aria-label', t('group.queryLabel', { index: index + 1 }));
      queryEl.value = group.query;
      queryEl.addEventListener('input', () => {
        group.query = queryEl.value;
        view.onDisplayChange();
      });
      const color = new ColorComponent(rowEl);
      color.colorPickerEl.setAttribute('aria-label', t('group.color', { index: index + 1 }));
      color.setValue(rgbToHex(group.color.rgb));
      // `input` as well as `change`: the graph recolours while the picker is still open.
      color.colorPickerEl.addEventListener('input', () => {
        group.color = { a: 1, rgb: hexToRgb(color.colorPickerEl.value) };
        view.onDisplayChange();
      });
      const removeEl = rowEl.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': t('group.remove', { index: index + 1 }) } });
      setIcon(removeEl, 'lucide-x');
      removeEl.addEventListener('click', () => {
        view.options.colorGroups.splice(index, 1);
        view.onDisplayChange();
        renderGroups(containerEl);
      });
    });
  };

  const render = (): void => {
    panelEl.empty();
    panelEl.toggleClass('is-close', isClosed());
    openEl.toggle(isClosed());
    controlButton(panelEl, 'mod-close', 'lucide-x', t('controls.close'), () => setClosed(true));
    controlButton(panelEl, 'mod-reset', 'lucide-rotate-ccw', t('controls.reset'), () => view.restoreDefaults());

    section('mod-filter', 'section.filters', 'collapse-filter', (el) => {
      new Setting(el).setClass('mod-search-setting').addSearch((search) => {
        search.setPlaceholder(t('filter.search')).setValue(view.options.search);
        search.inputEl.setAttribute('dir', 'auto');
        search.onChange((value) => {
          view.options.search = value;
          view.onFilterChange();
        });
      });
      if (view.local) {
        sliderRow(el, 'local.depth', LIMITS.localJumps, () => (view.local as LocalOptions).localJumps, (value) => {
          (view.local as LocalOptions).localJumps = Math.round(value);
          view.onFilterChange();
        });
        localToggle(el, 'local.backlinks', 'localBacklinks');
        localToggle(el, 'local.forelinks', 'localForelinks');
        localToggle(el, 'local.interlinks', 'localInterlinks');
      }
      optionToggle(el, 'filter.tags', 'showTags', () => view.onFilterChange());
      optionToggle(el, 'filter.attachments', 'showAttachments', () => view.onFilterChange());
      optionToggle(el, 'filter.existing', 'hideUnresolved', () => view.onFilterChange());
      optionToggle(el, 'filter.orphans', 'showOrphans', () => view.onFilterChange());
    });

    section('mod-color-groups', 'section.groups', 'collapse-color-groups', (el) => {
      const containerEl = el.createDiv('graph-color-groups-container');
      renderGroups(containerEl);
      const addEl = el.createDiv('graph-color-button-container').createEl('button', { cls: 'mod-cta', text: t('group.new'), attr: { type: 'button' } });
      addEl.addEventListener('click', () => {
        view.options.colorGroups.push({ query: '', color: { a: 1, rgb: nextGroupColor(view.options.colorGroups.length) } });
        view.onDisplayChange();
        renderGroups(containerEl);
        containerEl.querySelector<HTMLInputElement>('.graph-color-group:last-child input[type="text"]')?.focus();
      });
    });

    section('mod-display', 'section.display', 'collapse-display', (el) => {
      optionToggle(el, 'display.arrows', 'showArrow', () => view.onDisplayChange());
      optionSlider(el, 'display.textFade', 'textFadeMultiplier', () => view.onDisplayChange());
      optionSlider(el, 'display.nodeSize', 'nodeSizeMultiplier', () => view.onDisplayChange());
      optionSlider(el, 'display.lineSize', 'lineSizeMultiplier', () => view.onDisplayChange());
    });

    section('mod-forces', 'section.forces', 'collapse-forces', (el) => {
      optionSlider(el, 'forces.center', 'centerStrength', () => view.onForcesChange());
      optionSlider(el, 'forces.repel', 'repelStrength', () => view.onForcesChange());
      optionSlider(el, 'forces.link', 'linkStrength', () => view.onForcesChange());
      optionSlider(el, 'forces.distance', 'linkDistance', () => view.onForcesChange());
    });
  };

  // Wheel and touch inside the panel scroll the panel, never the graph behind it.
  for (const type of ['wheel', 'pointerdown', 'touchstart'] as const) panelEl.addEventListener(type, (evt) => evt.stopPropagation(), { passive: true });
  render();
  return { refresh: render };
}
