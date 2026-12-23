// @vitest-environment jsdom
// An answer is rendered by the pane's own path (render.ts): the app's parser and sanitiser, and
// only the app's own post-processors. Whatever a plugin registered never sees the model's text.
// Checked through the real host, with the same steps the transcript takes.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type * as O from 'obsidian';
import { Component, MarkdownPreviewRenderer, MarkdownRenderer } from '@obsidian';
import { createFakeApp, type FakeApp } from '../../obsidian/markdown/testing';
import { createAppHost, type AgentHost } from './host';
import { MARKER, safeMarkdown, stripMarkers } from './safe-markdown';

beforeAll(() => {
  // jsdom never loads an image, so the renderer's "wait for the image" would only end by its time limit.
  Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
});

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.replaceChildren();
});

function hostFor(fake: FakeApp): AgentHost {
  const plugin = { registerEvent: () => undefined, registerDomEvent: () => undefined, register: () => undefined };
  return createAppHost(fake.app, plugin as never);
}

/** Renders an answer the way the transcript does. */
async function render(markdown: string, fake: FakeApp = createFakeApp()): Promise<HTMLElement> {
  const host = hostFor(fake);
  const el = document.body.appendChild(document.createElement('div'));
  await host.renderMarkdown(safeMarkdown(markdown, host.codeBlockLanguages()), el, new Component() as never);
  stripMarkers(el);
  return el;
}

/** Registers what `Plugin.registerMarkdownCodeBlockProcessor` and `registerMarkdownPostProcessor` register. */
function spyProcessors(language: string): { blocks: string[]; generic: number } {
  const seen = { blocks: [] as string[], generic: 0 };
  const block = MarkdownPreviewRenderer.createCodeBlockPostProcessor(language, (source) => {
    seen.blocks.push(source);
  });
  const generic: O.MarkdownPostProcessor = () => {
    seen.generic++;
  };
  MarkdownPreviewRenderer.registerPostProcessor(block);
  MarkdownPreviewRenderer.registerCodeBlockPostProcessor(language, () => undefined);
  MarkdownPreviewRenderer.registerPostProcessor(generic);
  cleanups.push(() => {
    MarkdownPreviewRenderer.unregisterPostProcessor(block);
    MarkdownPreviewRenderer.unregisterPostProcessor(generic);
    MarkdownPreviewRenderer.unregisterCodeBlockPostProcessor(language);
  });
  return seen;
}

describe('rendering an answer: plugin processors', () => {
  // Each one opens a `plantuml` block in the real parser; a text rewrite line by line missed them.
  const FENCES: Record<string, string> = {
    'a plain fence': '```plantuml\nAlice -> Bob: secret\n```',
    'a fence in a footnote definition': 'See[^1]\n\n[^1]: ```plantuml\n    Alice -> Bob: secret\n    ```',
    'a fence after a byte order mark': '﻿```plantuml\nAlice -> Bob: secret\n```',
    'a fence with CRLF line ends': '```plantuml\r\nAlice -> Bob: secret\r\n```\r\n',
    'a fence with CR line ends': 'Intro\r\r```plantuml\rAlice -> Bob: secret\r```\r',
  };

  for (const [name, markdown] of Object.entries(FENCES)) {
    it(`never hands ${name} to a plugin`, async () => {
      const seen = spyProcessors('plantuml');
      // The control: rendered as a note, the plugin does get the block.
      const note = document.body.appendChild(document.createElement('div'));
      await MarkdownRenderer.render(createFakeApp().app, markdown, note, '', new Component() as never);
      expect(seen.blocks).toEqual(['Alice -> Bob: secret']);
      seen.blocks.length = 0;
      seen.generic = 0;

      const el = await render(markdown);
      expect(seen.blocks).toEqual([]);
      expect(seen.generic).toBe(0);
      expect(el.querySelector('pre code')!.textContent).toContain('Alice -> Bob: secret');
      expect(el.querySelector('.block-language-plantuml')).toBeNull();
    });
  }

  it('runs no plugin post-processor at all, so an inline query in the answer stays text', async () => {
    const seen = spyProcessors('dataviewjs');
    const el = await render('Count: `$= dv.pages().length` and `= this.file.name`.');
    expect(seen.generic).toBe(0);
    expect(el.querySelector('code')!.textContent).toBe('$= dv.pages().length');
  });

  it('still does what the app itself does with rendered Markdown', async () => {
    const el = await render('> [!note] Title\n> Body\n\n```ts\nconst a = 1;\n```\n\nA footnote[^1].\n\n[^1]: Here.');
    expect(el.querySelector('.callout .callout-icon svg')).not.toBeNull();
    expect(el.querySelector('pre > button.copy-code-button')).not.toBeNull();
    expect(el.querySelector('pre code.language-ts')).not.toBeNull();
    expect(el.querySelector('p')!.getAttribute('dir')).toBe('auto');
    expect(el.textContent).not.toContain(MARKER);
  });

  it('shows a diagram block as code instead of drawing it, wherever the fence sits', async () => {
    for (const markdown of ['```mermaid\ngraph TD; A-->B\n```', 'See[^1]\n\n[^1]: ```mermaid\n    graph TD; A-->B\n    ```', '﻿```mermaid\r\ngraph TD; A-->B\r\n```\r\n']) {
      const el = await render(markdown);
      expect(el.querySelector('.mermaid'), JSON.stringify(markdown)).toBeNull();
      expect(el.querySelector('pre code')!.textContent).toContain('graph TD; A-->B');
    }
  });
});
