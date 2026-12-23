import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as O from 'obsidian';
import { HoverPopover, MarkdownRenderer } from '@obsidian';
import { createPaneApp } from '../backlink/kit/testing';
import { PreviewContent } from './content';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function setUp(): { app: O.App; resolve: ReturnType<typeof vi.fn>; read: ReturnType<typeof vi.fn>; render: ReturnType<typeof vi.fn> } {
  const rig = createPaneApp({ 'Target.md': '# Target\n\nIntro of the target.\n', 'Doc.pdf': '' });
  // Links resolve to notes and to other files alike.
  rig.metadataCache.getFirstLinkpathDest = (linkpath: string) => rig.vault.files.get(linkpath) ?? rig.vault.files.get(`${linkpath}.md`) ?? null;
  const resolve = vi.spyOn(rig.metadataCache, 'getFirstLinkpathDest') as unknown as ReturnType<typeof vi.fn>;
  const read = vi.spyOn(rig.vault, 'cachedRead') as unknown as ReturnType<typeof vi.fn>;
  const render = vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined) as unknown as ReturnType<typeof vi.fn>;
  return { app: rig.app, resolve, read, render };
}

/** What the plugin does for a hovered link: a popover that shows after its delay, with the preview in it. */
function hover(app: O.App, linktext: string): { popover: HoverPopover; content: PreviewContent } {
  const targetEl = document.body.createEl('a', { text: linktext });
  const popover = new HoverPopover({ hoverPopover: null }, targetEl);
  const content = new PreviewContent(app, popover.hoverEl, { linktext, sourcePath: '' }, () => popover.hide());
  popover.addChild(content);
  return { popover, content };
}

describe('page preview content', () => {
  it.each(['Target', 'Doc.pdf'])('reads and renders nothing of %s while the popover waits, nor after the pointer moved on', async (linktext) => {
    vi.useFakeTimers();
    const { app, resolve, read, render } = setUp();
    const { popover } = hover(app, linktext);
    await vi.advanceTimersByTimeAsync(200);
    popover.hide();
    await vi.advanceTimersByTimeAsync(1000);
    expect(resolve).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
  });

  it('fills the popover once it shows', async () => {
    vi.useFakeTimers();
    const { app, render } = setUp();
    const note = hover(app, 'Target');
    await vi.advanceTimersByTimeAsync(300);
    await note.content.ready;
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]![1]).toContain('Intro of the target.');
    note.popover.hide();

    const pdf = hover(app, 'Doc.pdf');
    await vi.advanceTimersByTimeAsync(300);
    await pdf.content.ready;
    expect(render).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[1]![1]).toBe('![[Doc.pdf]]');
    pdf.popover.hide();
  });

  it('fills the long-press sheet as soon as it is loaded, and knows its title right away', async () => {
    const { app, resolve, render } = setUp();
    const content = new PreviewContent(app, document.body.createDiv(), { linktext: 'Target#Intro', sourcePath: '' }, () => {});
    expect(resolve).not.toHaveBeenCalled();
    content.load();
    expect(content.title).toBe('Target > Intro');
    await content.ready;
    expect(render).toHaveBeenCalledTimes(1);
    content.unload();
  });
});
