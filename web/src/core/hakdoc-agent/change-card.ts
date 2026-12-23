// One proposed or applied change as a card: what it is, the diff per file, and what can be done
// with it. Used in a conversation, in the record of an outside agent's writes and in the settings.
import { setIcon } from '@obsidian';
import type { Change, ChangeFile, ChangeStatus } from '@shared/agent/protocol.ts';
import { parseUnifiedDiff, renderDiff } from './diff';
import type { AgentHost } from './host';
import { t, type StringKey } from './strings';
import { disclosure, textButton } from './ui';

export interface ChangeCardActions {
  approve?(change: Change): void;
  approveAll?(change: Change): void;
  reject?(change: Change): void;
  /** `force` after the first try reported a conflict. */
  undo?(change: Change, force: boolean): void;
}

/** What the card shows besides the change itself; kept by the owner across re-renders. */
export interface ChangeCardUi {
  busy?: boolean;
  /** A line of feedback under the card (a conflict, an error). */
  message?: string;
  /** The last undo met a conflict: offer to undo anyway. */
  conflict?: boolean;
}

const STATUS_KEY: Record<ChangeStatus, StringKey> = {
  pending: 'change.status.pending',
  applied: 'change.status.applied',
  rejected: 'change.status.rejected',
  stale: 'change.status.stale',
  failed: 'change.status.failed',
  undone: 'change.status.undone',
};

const OP_ICON: Record<ChangeFile['op'], string> = { create: 'lucide-file-plus', modify: 'lucide-file-pen', move: 'lucide-folder-input' };

/** Rows above which a diff starts closed unless it is waiting for a decision. */
const AUTO_OPEN_ROWS = 40;

function reasonText(change: Change): string | null {
  if (change.status === 'rejected') {
    if (change.error === 'timeout') return t('change.rejected.timeout');
    if (change.error === 'cancel') return t('change.rejected.cancel');
    return change.note ? t('change.rejected.note', { note: change.note }) : null;
  }
  if (change.status === 'stale') return t('change.stale');
  if (change.status === 'failed') {
    // The reducer closes a change that was still pending when its turn ended with the turn's reason.
    if (!change.error || /^(server_restarted|cancelled|error|internal)$/.test(change.error)) return t('change.interrupted');
    return change.error;
  }
  return null;
}

/** A string that changes whenever the card would look different. */
export function changeCardSignature(change: Change | undefined, ui: ChangeCardUi | undefined, interactive: boolean): string {
  if (!change) return 'missing';
  return [change.id, change.status, change.error ?? '', change.note ?? '', ui?.busy ? 'busy' : '', ui?.message ?? '', ui?.conflict ? 'conflict' : '', interactive ? 'i' : ''].join('|');
}

export function renderChangeCard(parent: HTMLElement, change: Change, host: AgentHost, actions: ChangeCardActions, ui: ChangeCardUi = {}): HTMLElement {
  const card = parent.createDiv({
    cls: `hakdoc-agent-change mod-${change.status}`,
    attr: { role: 'group', 'aria-label': `${change.summary}. ${t(STATUS_KEY[change.status])}`, 'data-change-id': change.id },
  });

  const header = card.createDiv('hakdoc-agent-change-header');
  setIcon(header.createSpan({ cls: 'hakdoc-agent-change-icon', attr: { 'aria-hidden': 'true' } }), OP_ICON[change.files[0]?.op ?? 'modify']);
  header.createSpan({ cls: 'hakdoc-agent-change-summary', text: change.summary, attr: { dir: 'auto' } });
  header.createSpan({ cls: `hakdoc-agent-badge mod-${change.status}`, text: t(STATUS_KEY[change.status]) });

  for (const file of change.files) {
    const fileEl = card.createDiv('hakdoc-agent-change-file');
    const rows = file.diff ? parseUnifiedDiff(file.diff) : [];
    const head = fileEl.createDiv('hakdoc-agent-change-file-head');
    const open = head.createEl('button', {
      cls: 'hakdoc-agent-link hakdoc-agent-change-path',
      text: file.path,
      attr: { type: 'button', 'aria-label': t('change.open', { path: file.path }), dir: 'auto' },
    });
    // A note that was never written (a rejected creation) cannot be opened.
    open.disabled = !host.noteExists(file.path);
    open.addEventListener('click', (evt) => host.openNote(file.path, evt.metaKey || evt.ctrlKey));
    if (file.added > 0 || file.removed > 0) {
      const counts = head.createSpan({ cls: 'hakdoc-agent-change-counts' });
      if (file.added > 0) counts.createSpan({ cls: 'mod-add', text: `+${file.added}` });
      if (file.removed > 0) counts.createSpan({ cls: 'mod-del', text: `−${file.removed}` });
    }
    if (file.op === 'move' && file.fromPath) fileEl.createDiv({ cls: 'hakdoc-agent-change-moved', text: t('change.moved', { from: file.fromPath }), attr: { dir: 'auto' } });
    if (rows.length > 0) {
      // The path is on the line above: the toggle only says what it opens, in full for a screen reader.
      const label = t('change.diff', { path: file.path });
      const section = disclosure(fileEl, t('change.diff.short'), change.status === 'pending' || rows.length <= AUTO_OPEN_ROWS, 'hakdoc-agent-change-diff');
      section.summaryEl.setAttribute('aria-label', label);
      renderDiff(section.bodyEl, rows, label);
    } else if (file.op === 'move' && !file.diffTruncated) {
      fileEl.createDiv({ cls: 'hakdoc-agent-change-moved', text: t('change.no-diff') });
    }
    if (file.diffTruncated) fileEl.createDiv({ cls: 'hakdoc-agent-change-moved', text: t('change.truncated') });
  }

  const reason = reasonText(change);
  if (reason) card.createDiv({ cls: 'hakdoc-agent-change-reason', text: reason, attr: { dir: 'auto' } });

  const buttons = card.createDiv('hakdoc-agent-change-actions');
  if (change.status === 'pending' && actions.approve) {
    const approve = textButton(buttons, t('change.approve'), { icon: 'lucide-check', cls: 'mod-cta' });
    approve.disabled = !!ui.busy;
    approve.addEventListener('click', () => actions.approve?.(change));
    if (actions.reject) {
      const reject = textButton(buttons, t('change.reject'), { icon: 'lucide-x' });
      reject.disabled = !!ui.busy;
      reject.addEventListener('click', () => actions.reject?.(change));
    }
    if (actions.approveAll) {
      const all = textButton(buttons, t('change.approve-all'), { icon: 'lucide-check-check', cls: 'hakdoc-agent-change-all' });
      all.disabled = !!ui.busy;
      all.title = t('change.approve-all.hint');
      all.addEventListener('click', () => actions.approveAll?.(change));
    }
  }
  if (change.status === 'applied' && actions.undo) {
    const undo = textButton(buttons, ui.conflict ? t('change.undo.force') : t('change.undo'), { icon: 'lucide-undo-2', cls: ui.conflict ? 'mod-warning' : '' });
    undo.disabled = !!ui.busy;
    undo.addEventListener('click', () => actions.undo?.(change, !!ui.conflict));
  }
  if (buttons.childElementCount === 0) buttons.remove();

  // Always present, so a screen reader hears the outcome of an action when it arrives.
  card.createDiv({ cls: 'hakdoc-agent-change-feedback', text: ui.message ?? '', attr: { 'aria-live': 'polite', dir: 'auto' } });
  return card;
}
