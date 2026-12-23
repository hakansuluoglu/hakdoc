// `obsidian://` links clicked inside the app go to the protocol action table. One app per file: the
// registrar installs a document-level listener.
import { expect, it, vi } from 'vitest';
import { registerBuiltins } from './builtins';
import { bootLayout, createFakeApp, registerNoteView, sleep } from './testing';

vi.mock('../ui/menu', async () => {
  const ui = await import('./testing-ui');
  return { Menu: ui.FakeMenu, MenuItem: ui.FakeMenuItem, MenuSeparator: class {} };
});
vi.mock('../ui/notice', async () => {
  const ui = await import('./testing-ui');
  return { Notice: ui.FakeNotice };
});

it('dispatches a clicked obsidian:// link and leaves other links alone', async () => {
  const fake = createFakeApp({ files: { 'Welcome.md': 'hello', 'Notes/Other.md': 'other' } });
  registerBuiltins(fake.app);
  registerNoteView(fake.app);
  await bootLayout(fake);
  const seen: unknown[] = [];
  fake.app.workspace.protocolHandler.register('probe', (params) => seen.push(params));

  const link = document.body.createEl('a', { href: 'obsidian://probe?x=1&flag', text: 'go' });
  const inner = link.createSpan({ text: 'inner' });
  const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  inner.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(seen).toEqual([{ action: 'probe', x: '1', flag: 'true' }]);

  const web = document.body.createEl('a', { href: 'https://example.com', text: 'web' });
  const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  web.dispatchEvent(plain);
  expect(plain.defaultPrevented).toBe(false);

  // Somebody else already handled the click: hands off.
  const handled = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  link.addEventListener('click', (evt) => evt.preventDefault(), { once: true });
  link.dispatchEvent(handled);
  expect(seen).toHaveLength(1);

  document.body.createEl('a', { href: 'obsidian://open?file=Notes%2FOther', text: 'open' }).click();
  await sleep(10);
  expect(fake.workspace.getActiveFile()?.path).toBe('Notes/Other.md');
});
