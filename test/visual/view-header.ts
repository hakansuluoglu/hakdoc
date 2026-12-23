// `.view-header` of dom-and-css §3.4 with the mobile-only sidebar toggle first (§9).
import { div, el, icon, iconButton, span } from './dom';

export interface ViewAction {
  icon: string;
  label: string;
  cls?: string;
}

export interface ViewHeaderOptions {
  title: string;
  crumbs?: string[];
  actions?: ViewAction[];
  editable?: boolean;
  backDisabled?: boolean;
  forwardDisabled?: boolean;
}

export const DEFAULT_ACTIONS: ViewAction[] = [
  { icon: 'lucide-bookmark', label: 'Bookmark', cls: 'mod-bookmark' },
  { icon: 'lucide-edit-3', label: 'Current view: reading. Click to edit' },
  { icon: 'lucide-more-vertical', label: 'More options' },
];

export function viewHeader(content: HTMLElement, options: ViewHeaderOptions): HTMLDivElement {
  const header = div(content, 'view-header');
  const left = div(header, 'view-header-left');
  icon(el(left, 'button', 'view-action clickable-icon mod-left-split-toggle mod-raised sidebar-toggle-button mod-primary mod-left', undefined, { 'aria-label': 'Toggle left sidebar' }), 'sidebar-toggle-button-icon');
  const nav = div(left, 'view-header-nav-buttons');
  iconButton(nav, 'button', '', 'lucide-arrow-left', 'Navigate back', options.backDisabled ? { 'aria-disabled': 'true' } : undefined);
  iconButton(nav, 'button', '', 'lucide-arrow-right', 'Navigate forward', options.forwardDisabled === false ? undefined : { 'aria-disabled': 'true' });
  const titleContainer = div(header, 'view-header-title-container mod-fade mod-at-start');
  const parentEl = div(titleContainer, 'view-header-title-parent');
  for (const crumb of options.crumbs ?? []) {
    span(parentEl, 'view-header-breadcrumb', crumb, { draggable: 'true' });
    span(parentEl, 'view-header-breadcrumb-separator', '/');
  }
  div(titleContainer, 'view-header-title', options.title, options.editable === false ? { tabindex: -1 } : { contenteditable: 'true', tabindex: -1, spellcheck: 'false' });
  const actions = div(header, 'view-actions mod-raised');
  for (const action of options.actions ?? DEFAULT_ACTIONS) {
    iconButton(actions, 'button', `view-action${action.cls ? ` ${action.cls}` : ''}`, action.icon, action.label);
  }
  return header;
}
