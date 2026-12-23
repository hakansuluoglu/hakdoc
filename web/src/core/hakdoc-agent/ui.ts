// Small DOM builders shared by the pane's parts. Real `<button>` elements everywhere, so keyboard,
// touch and assistive technology get the same controls.
import { setIcon } from '@obsidian';
import type { AgentHost } from './host';
import { t } from './strings';

export function iconButton(parent: HTMLElement, icon: string, label: string, cls: string = ''): HTMLButtonElement {
  const button = parent.createEl('button', {
    cls: `clickable-icon hakdoc-agent-icon-button ${cls}`.trim(),
    attr: { type: 'button', 'aria-label': label, title: label },
  });
  setIcon(button, icon);
  return button;
}

export function textButton(parent: HTMLElement, text: string, options: { icon?: string; cls?: string; label?: string } = {}): HTMLButtonElement {
  const button = parent.createEl('button', {
    cls: `hakdoc-agent-button ${options.cls ?? ''}`.trim(),
    attr: { type: 'button', ...(options.label ? { 'aria-label': options.label } : {}) },
  });
  if (options.icon) setIcon(button.createSpan({ cls: 'hakdoc-agent-button-icon', attr: { 'aria-hidden': 'true' } }), options.icon);
  button.createSpan({ cls: 'hakdoc-agent-button-label', text });
  return button;
}

/**
 * A button that copies `getText()` and says so for a moment. The label names what is copied, since a
 * screen has several of these. `compact` draws the icon alone (next to a value, on a code block).
 */
export function copyButton(parent: HTMLElement, host: AgentHost, getText: () => string, label: string, compact: boolean = false): HTMLButtonElement {
  const button = compact ? iconButton(parent, 'lucide-copy', label, 'hakdoc-agent-copy') : textButton(parent, t('copy'), { icon: 'lucide-copy', cls: 'hakdoc-agent-copy', label });
  const labelEl = button.querySelector<HTMLElement>('.hakdoc-agent-button-label');
  const iconEl = button.querySelector<HTMLElement>('.hakdoc-agent-button-icon') ?? button;
  // Announced when the copy succeeded; the button's own label stays what it does.
  const statusEl = button.createSpan({ cls: 'hakdoc-agent-sr', attr: { role: 'status' } });
  let timer: number | null = null;
  button.addEventListener('click', () => {
    void host.copy(getText()).then((ok) => {
      if (!ok) {
        host.notice(t('copy-failed'));
        return;
      }
      labelEl?.setText(t('copied'));
      setIcon(iconEl, 'lucide-check');
      if (compact) iconEl.appendChild(statusEl);
      statusEl.setText(t('copied'));
      button.addClass('is-done');
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        labelEl?.setText(t('copy'));
        setIcon(iconEl, 'lucide-copy');
        if (compact) iconEl.appendChild(statusEl);
        statusEl.setText('');
        button.removeClass('is-done');
      }, 1600);
    });
  });
  return button;
}

/** A section that opens and closes; a native `<details>`, so it works without script and by keyboard. */
export function disclosure(parent: HTMLElement, summary: string, open: boolean, cls: string = ''): { el: HTMLDetailsElement; summaryEl: HTMLElement; bodyEl: HTMLElement } {
  const el = parent.createEl('details', { cls: `hakdoc-agent-details ${cls}`.trim() });
  el.open = open;
  const summaryEl = el.createEl('summary', { cls: 'hakdoc-agent-details-summary' });
  setIcon(summaryEl.createSpan({ cls: 'hakdoc-agent-details-chevron', attr: { 'aria-hidden': 'true' } }), 'lucide-chevron-right');
  summaryEl.createSpan({ cls: 'hakdoc-agent-details-title', text: summary });
  const bodyEl = el.createDiv('hakdoc-agent-details-body');
  return { el, summaryEl, bodyEl };
}

/**
 * A block of text to paste somewhere else: what is shown (possibly with the token masked) and a copy
 * button in its corner that yields `getText()`.
 */
export function codeBlock(parent: HTMLElement, host: AgentHost, shown: string, getText: () => string, label: string, copyLabel: string): HTMLElement {
  const block = parent.createDiv('hakdoc-agent-code-block');
  const pre = block.createEl('pre', { cls: 'hakdoc-agent-code', attr: { tabindex: '0', role: 'group', 'aria-label': label } });
  pre.createEl('code', { text: shown, attr: { dir: 'ltr' } });
  copyButton(block, host, getText, copyLabel, true);
  return block;
}

/** `12 Mar`, or `14:05` for today: short enough for a list row. */
export function shortTime(ts: number, now: number = Date.now()): string {
  const date = new Date(ts);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  try {
    return sameDay
      ? date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** The file name of a vault path, without `.md`. */
export function baseName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.replace(/\.md$/i, '');
}
