import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckboxWidget } from './widgets';

/** The slice of an editor view the checkbox uses, over a real document. */
function fakeView(doc: string, widgetPos: number): { view: EditorView; dispatch: ReturnType<typeof vi.fn>; dom: HTMLElement } {
  const dispatch = vi.fn();
  const dom = document.body.appendChild(document.createElement('div'));
  const view = { state: EditorState.create({ doc }), posAtDOM: () => widgetPos, dispatch, dom } as unknown as EditorView;
  return { view, dispatch, dom };
}

describe('CheckboxWidget', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('toggles the status character when nobody else handles the click, before the click is over', () => {
    const doc = 'intro\n- [ ] water the plants';
    const { view, dispatch, dom } = fakeView(doc, doc.indexOf('[ ]'));
    const label = dom.appendChild(new CheckboxWidget(' ').toDOM(view));
    label.querySelector('input')!.click();
    // No timer has run yet: the change is made while the event is still being delivered.
    expect(dispatch).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]![0]).toMatchObject({ changes: { from: doc.indexOf('[ ]') + 1, to: doc.indexOf('[ ]') + 2, insert: 'x' } });
  });

  it('clears a custom status back to open', () => {
    const doc = '1. [/] half done';
    const { view, dispatch, dom } = fakeView(doc, 3);
    const label = dom.appendChild(new CheckboxWidget('/').toDOM(view));
    label.querySelector('input')!.click();
    vi.runAllTimers();
    expect(dispatch.mock.calls[0]![0]).toMatchObject({ changes: { from: 4, to: 5, insert: ' ' } });
  });

  it('leaves the line alone when a listener further up took the click over (Tasks)', () => {
    const doc = '- [ ] water the plants';
    const { view, dispatch, dom } = fakeView(doc, 2);
    const label = dom.appendChild(new CheckboxWidget(' ').toDOM(view));
    // The plugin's listener is on the editor element, so it runs after the checkbox's own.
    dom.addEventListener('click', (evt) => evt.preventDefault());
    label.querySelector('input')!.click();
    vi.runAllTimers();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('still toggles when a listener further up stops the event without handling it', () => {
    const doc = '- [ ] water the plants';
    const { view, dispatch, dom } = fakeView(doc, 2);
    const label = dom.appendChild(new CheckboxWidget(' ').toDOM(view));
    dom.addEventListener('click', (evt) => evt.stopPropagation());
    label.querySelector('input')!.click();
    expect(dispatch).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the widget was replaced before the click settled', () => {
    const { view, dispatch, dom } = fakeView('- [ ] water the plants', 2);
    const label = dom.appendChild(new CheckboxWidget(' ').toDOM(view));
    dom.addEventListener('click', () => label.remove());
    label.querySelector('input')!.click();
    vi.runAllTimers();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
