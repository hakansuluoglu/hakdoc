// Quick actions: nothing is written into the note until the user accepts what the diff shows.
import { afterEach, describe, expect, it } from 'vitest';
import type { Editor, EditorPosition } from 'obsidian';
import { plannedEdit, QuickActionModal, type QuickAction } from './quick';
import { t } from './strings';
import { FakeAgentApi, FakeApiError, FakeHost, settle } from './testing';

/** Just enough of an editor: a text and one selection. */
class TextEditor {
  text: string;
  from: number;
  to: number;
  focused = 0;

  constructor(text: string, selected: string) {
    this.text = text;
    this.from = selected === '' ? text.length : text.indexOf(selected);
    this.to = this.from + selected.length;
  }

  private pos(offset: number): EditorPosition {
    const before = this.text.slice(0, offset).split('\n');
    return { line: before.length - 1, ch: before[before.length - 1]!.length };
  }

  posToOffset(pos: EditorPosition): number {
    const lines = this.text.split('\n');
    let offset = 0;
    for (let line = 0; line < pos.line; line++) offset += lines[line]!.length + 1;
    return offset + pos.ch;
  }

  getCursor(which?: string): EditorPosition {
    return this.pos(which === 'from' ? this.from : this.to);
  }

  getValue(): string {
    return this.text;
  }

  getRange(from: EditorPosition, to: EditorPosition): string {
    return this.text.slice(this.posToOffset(from), this.posToOffset(to));
  }

  replaceRange(replacement: string, from: EditorPosition, to: EditorPosition): void {
    this.text = this.text.slice(0, this.posToOffset(from)) + replacement + this.text.slice(this.posToOffset(to));
  }

  focus(): void {
    this.focused++;
  }
}

const NOTE = '# Plan\n\nThe first paragraph is rather long and winding.\n\nThe end.\n';
const SELECTED = 'The first paragraph is rather long and winding.';
const modals: QuickActionModal[] = [];

function open(action: QuickAction, selected: string = SELECTED, setup: (api: FakeAgentApi) => void = () => {}) {
  const api = new FakeAgentApi();
  const host = new FakeHost();
  setup(api);
  const editor = new TextEditor(NOTE, selected);
  const modal = new QuickActionModal({ app: {} as never, api, host, editor: editor as unknown as Editor, path: 'Plan.md', action });
  modal.open();
  modals.push(modal);
  const button = (label: string): HTMLButtonElement => {
    const found = Array.from(modal.modalEl.querySelectorAll<HTMLButtonElement>('button')).find((item) => (item.textContent ?? '').trim() === label);
    if (!found) throw new Error(`no button "${label}" in\n${modal.modalEl.innerHTML}`);
    return found;
  };
  return { api, host, editor, modal, button, el: modal.modalEl };
}

afterEach(() => {
  for (const modal of modals.splice(0)) modal.close();
  document.body.empty();
});

describe('quick actions', () => {
  it('rewrites the selection: asks how, shows the diff, and replaces only on accept', async () => {
    const q = open('rewrite', SELECTED, (api) => (api.quickText = ['The first paragraph ', 'is short.']));
    // Nothing is sent before the user said how to rewrite.
    expect(q.api.called('quick')).toEqual([]);
    expect(q.button(t('quick.run')).disabled).toBe(true);
    const input = q.el.querySelector('input') as HTMLInputElement;
    input.value = 'shorter';
    input.dispatchEvent(new Event('input'));
    q.button(t('quick.run')).click();
    await settle();
    await settle();
    expect(q.api.called('quick')).toEqual([[{ action: 'rewrite', path: 'Plan.md', selection: SELECTED, instruction: 'shorter' }]]);
    const lines = Array.from(q.el.querySelectorAll('.hakdoc-agent-diff-line')).map((line) => `${line.className.split('mod-')[1]}:${line.querySelector('.hakdoc-agent-diff-text')!.textContent}`);
    expect(lines).toEqual([`del:${SELECTED}`, 'add:The first paragraph is short.']);
    // The note is untouched until the user accepts.
    expect(q.editor.text).toBe(NOTE);
    q.button(t('quick.replace')).click();
    expect(q.editor.text).toBe('# Plan\n\nThe first paragraph is short.\n\nThe end.\n');
    expect(q.editor.focused).toBe(1);
    expect(q.modal.containerEl.parentNode).toBeNull();
  });

  it('discards without touching the note', async () => {
    const q = open('summarize');
    await settle();
    await settle();
    q.button(t('quick.discard')).click();
    expect(q.editor.text).toBe(NOTE);
  });

  it('summarises: inserts after the selection by default, or replaces it, and the diff follows the choice', async () => {
    const q = open('summarize', SELECTED, (api) => (api.quickText = ['A long paragraph.']));
    await settle();
    await settle();
    expect(q.api.called('quick')).toEqual([[{ action: 'summarize', path: 'Plan.md', selection: SELECTED }]]);
    const kinds = (): string[] => Array.from(q.el.querySelectorAll('.hakdoc-agent-diff-line')).map((line) => line.className.split('mod-')[1]!);
    expect(kinds()).toEqual(['ctx', 'add', 'add']);
    q.el.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1]!.click();
    expect(kinds()).toEqual(['del', 'add']);
    q.el.querySelectorAll<HTMLButtonElement>('[role="radio"]')[0]!.click();
    q.el.querySelector<HTMLButtonElement>('.modal-button-container .mod-cta')!.click();
    expect(q.editor.text).toBe(`# Plan\n\n${SELECTED}\n\nA long paragraph.\n\nThe end.\n`);
  });

  it('continues writing from the cursor with the text before and after it as context', async () => {
    const q = open('continue', '', (api) => (api.quickText = ['And then some.']));
    await settle();
    await settle();
    expect(q.api.called('quick')).toEqual([[{ action: 'continue', path: 'Plan.md', before: NOTE, after: '' }]]);
    q.button(t('quick.insert-cursor')).click();
    expect(q.editor.text).toBe(`${NOTE}And then some.`);
  });

  it('never writes over text that changed while the model was working', async () => {
    const q = open('summarize', SELECTED, (api) => (api.quickText = ['A summary.']));
    await settle();
    await settle();
    q.editor.text = q.editor.text.replace('rather long', 'now different');
    q.el.querySelector<HTMLButtonElement>('.modal-button-container .mod-cta')!.click();
    expect(q.editor.text).toContain('now different');
    expect(q.editor.text).not.toContain('A summary.');
    expect(q.host.copied).toEqual(['A summary.']);
    expect(q.host.notices).toEqual([t('quick.moved')]);
  });

  it('does not insert a continuation where the cursor was once the note has moved underneath', async () => {
    const api = new FakeAgentApi();
    api.quickText = ['And then some.'];
    const host = new FakeHost();
    const editor = new TextEditor(NOTE, SELECTED);
    // The cursor at the end of the paragraph, nothing selected.
    editor.from = editor.to;
    const modal = new QuickActionModal({ app: {} as never, api, host, editor: editor as unknown as Editor, path: 'Plan.md', action: 'continue' });
    modal.open();
    modals.push(modal);
    await settle();
    await settle();
    // Lines arrive above while the model works (a sync, the agent writing to the same note).
    editor.text = `Synced.\n${editor.text}`;
    const insert = Array.from(modal.modalEl.querySelectorAll<HTMLButtonElement>('button')).find((item) => (item.textContent ?? '').trim() === t('quick.insert-cursor'))!;
    insert.click();
    expect(editor.text).toBe(`Synced.\n${NOTE}`);
    expect(host.copied).toEqual(['And then some.']);
    expect(host.notices).toEqual([t('quick.moved')]);
  });

  it('shows the text while it streams and can be stopped', async () => {
    let release!: () => void;
    const q = open('summarize', SELECTED, (api) => {
      api.quickText = ['Partial'];
      api.quickHold = new Promise<void>((resolve) => (release = resolve));
    });
    await settle();
    expect(q.el.querySelector('.hakdoc-agent-quick-live')!.textContent).toBe('Partial');
    expect(q.el.querySelector('[role="status"]')!.textContent).toBe(t('quick.working'));
    q.button(t('quick.stop')).click();
    await settle();
    await settle();
    // What arrived before the stop can still be used.
    expect(q.el.querySelectorAll('.hakdoc-agent-diff-line.mod-add').length).toBeGreaterThan(0);
    release();
  });

  it('reports a failure and offers to try again', async () => {
    const q = open('summarize', SELECTED, (api) => api.failures.set('quick', new FakeApiError('EAGENT_NO_KEY', 'no key', 503)));
    await settle();
    await settle();
    expect(q.el.querySelector('[role="alert"]')!.textContent).toBe(t('quick.failed', { message: t('quick.no-model') }));
    q.button(t('quick.again')).click();
    await settle();
    await settle();
    expect(q.api.called('quick')).toHaveLength(2);
    expect(q.el.querySelector('.hakdoc-agent-diff')).not.toBeNull();
  });

  it('reports an error the model stream ended with', async () => {
    const q = open('summarize', SELECTED, (api) => {
      api.quickText = [];
      api.quickFinal = { type: 'error', code: 'rate_limited', message: 'The provider is limiting requests.' };
    });
    await settle();
    await settle();
    expect(q.el.querySelector('[role="alert"]')!.textContent).toBe(t('quick.failed', { message: 'The provider is limiting requests.' }));
  });

  it('plans the edit for each mode', () => {
    expect(plannedEdit('old', 'new', 'replace', 'rewrite')).toEqual({ before: 'old', after: 'new' });
    expect(plannedEdit('A sentence.', 'Another.', 'insert', 'continue')).toEqual({ before: 'A sentence.', after: 'A sentence. Another.' });
    expect(plannedEdit('A line\n', 'Next.', 'insert', 'continue')).toEqual({ before: 'A line\n', after: 'A line\nNext.' });
    expect(plannedEdit('Para.', 'Summary.', 'insert', 'summarize')).toEqual({ before: 'Para.', after: 'Para.\n\nSummary.' });
    expect(plannedEdit('', 'Text.', 'insert', 'continue')).toEqual({ before: '', after: 'Text.' });
  });
});
