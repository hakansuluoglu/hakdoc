// Its own file: the fallback lives on `document.body` for the life of the page, so it must not share
// a document with tests that install it for other apps.
import { describe, expect, it } from 'vitest';
import type * as I from '../internal';
import { registerBuiltins } from './builtins';

describe('document-wide link fallback', () => {
  it('opens an internal link rendered outside any reading view, against the active file, once', async () => {
    const { Component } = await import('../base/component');
    const { MarkdownRenderer } = await import('./renderer');
    const { createFakeApp } = await import('./testing');
    const fake = createFakeApp({ 'Active.md': '', 'Target.md': '' });
    (fake.workspace as unknown as { getActiveFile(): unknown }).getActiveFile = () => fake.file('Active.md');
    registerBuiltins(fake.app as unknown as I.AppInternal);
    registerBuiltins(fake.app as unknown as I.AppInternal);

    const pane = document.body.createDiv({ cls: 'plugin-pane' });
    // happy-dom keeps the sanitiser inert, which does not matter for what is tested here.
    await MarkdownRenderer.render(fake.app, '[[Target#Heading]] and #tag', pane, 'Elsewhere.md', new Component());
    const link = pane.querySelector('a.internal-link') as HTMLElement;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(fake.opened).toEqual([{ linktext: 'Target#Heading', sourcePath: 'Active.md', newLeaf: false }]);

    // A click a plugin handled and prevented is not opened a second time.
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(fake.opened).toHaveLength(1);

    (pane.querySelector('a.tag') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(fake.searches).toEqual(['tag:#tag']);
    pane.remove();
  });
});
