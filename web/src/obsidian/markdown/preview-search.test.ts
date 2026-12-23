import { afterEach, describe, expect, it } from 'vitest';
import { PreviewSearch, type PreviewSearchHost, type SearchableSection } from './preview-search';

interface Section extends SearchableSection {
  line: number;
}

function setup(blocks: string[]): { search: PreviewSearch<Section>; host: PreviewSearchHost<Section>; revealed: number[]; sections: Section[] } {
  const containerEl = document.body.createDiv('markdown-reading-view');
  const scrollEl = containerEl.createDiv({ cls: 'markdown-preview-view', attr: { tabindex: '-1' } });
  const sections: Section[] = blocks.map((html, line) => {
    const el = createDiv();
    el.innerHTML = html;
    return { el, line };
  });
  // The first block is in the document, the others are detached, as the virtual display leaves them.
  if (sections[0]) scrollEl.appendChild(sections[0].el);
  const revealed: number[] = [];
  const host: PreviewSearchHost<Section> = {
    containerEl,
    scrollEl,
    sections: () => sections,
    whenRendered: () => Promise.resolve(),
    reveal: (section) => {
      revealed.push(section.line);
      scrollEl.appendChild(section.el);
    },
  };
  return { search: new PreviewSearch(host), host, revealed, sections };
}

function type(search: PreviewSearch<Section>, text: string): void {
  search.inputEl.value = text;
  search.search(false);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('PreviewSearch', () => {
  it('opens a bar above the scroller with the field focused and labelled controls', () => {
    const { search, host } = setup(['<p>one</p>']);
    search.open();
    expect(host.containerEl.firstElementChild).toBe(search.containerEl);
    expect(search.containerEl.classList.contains('document-search-container')).toBe(true);
    expect(document.activeElement).toBe(search.inputEl);
    const labels = Array.from(search.containerEl.querySelectorAll('button')).map((button) => button.getAttribute('aria-label'));
    expect(labels).toEqual(['Previous match', 'Next match', 'Close search']);
  });

  it('counts hits in attached and detached blocks, ignoring case and diacritics', () => {
    const { search } = setup(['<p>Günlük notes</p>', '<p>a gunluk entry and GÜNLÜK again</p>', '<p>nothing</p>']);
    search.open();
    type(search, 'gunluk');
    expect(search.state).toEqual({ count: 3, current: 0 });
    expect(search.containerEl.querySelector('.document-search-count')?.textContent).toBe('1 of 3');
  });

  it('finds text that runs across inline elements and skips controls', () => {
    const { search } = setup(['<p>bold <strong>te</strong>xt here</p><button class="copy-code-button">text</button>']);
    search.open();
    type(search, 'text');
    expect(search.state.count).toBe(1);
  });

  it('steps through the hits in both directions, wraps around and reveals detached blocks', () => {
    const { search, revealed } = setup(['<p>alpha</p>', '<p>alpha beta</p>', '<p>alpha</p>']);
    search.open();
    type(search, 'alpha');
    expect(revealed).toEqual([]);
    search.step(1);
    expect(search.state.current).toBe(1);
    expect(revealed).toEqual([1]);
    search.step(1);
    search.step(1);
    expect(search.state.current).toBe(0);
    search.step(-1);
    expect(search.state.current).toBe(2);
  });

  it('says so when nothing matches, and clears with the field', () => {
    const { search } = setup(['<p>alpha</p>']);
    search.open();
    type(search, 'zzz');
    expect(search.state.count).toBe(0);
    expect(search.containerEl.classList.contains('mod-no-match')).toBe(true);
    expect(search.containerEl.querySelector('.document-search-count')?.textContent).toBe('No matches');
    type(search, '');
    expect(search.containerEl.classList.contains('mod-no-match')).toBe(false);
  });

  it('handles Enter, Shift+Enter and Escape in the field', () => {
    const { search, host } = setup(['<p>alpha alpha alpha</p>']);
    search.open();
    type(search, 'alpha');
    const press = (key: string, shiftKey = false): void => {
      search.inputEl.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    };
    press('Enter');
    expect(search.state.current).toBe(1);
    press('Enter', true);
    expect(search.state.current).toBe(0);
    press('Escape');
    expect(search.opened).toBe(false);
    expect(host.containerEl.contains(search.containerEl)).toBe(false);
    expect(document.activeElement).toBe(host.scrollEl);
  });

  it('looks the hits up afresh when the content was rendered again, without stepping or revealing', () => {
    const { search, sections, revealed } = setup(['<p>alpha beta alpha</p>', '<p>gamma alpha</p>']);
    search.open();
    type(search, 'alpha');
    search.step(1);
    expect(search.state).toEqual({ count: 3, current: 1 });
    const before = revealed.length;
    // The note changed on another device: one block went, the other has a single hit left.
    sections.pop();
    (sections[0] as Section).el.innerHTML = '<p>alpha only once now</p>';
    search.refresh();
    expect(search.state).toEqual({ count: 1, current: 0 });
    expect(search.containerEl.querySelector('.document-search-count')?.textContent).toBe('1 of 1');
    expect(revealed.length).toBe(before);
    // Nothing left to find: the count says so instead of pointing at hits that are gone.
    (sections[0] as Section).el.innerHTML = '<p>nothing</p>';
    search.refresh();
    expect(search.state).toEqual({ count: 0, current: -1 });
    expect(search.containerEl.classList.contains('mod-no-match')).toBe(true);
  });

  it('does nothing on refresh while closed', () => {
    const { search } = setup(['<p>alpha</p>']);
    search.open();
    type(search, 'alpha');
    search.close();
    search.refresh();
    expect(search.state.count).toBe(0);
  });

  it('searches again with the remembered text when reopened', () => {
    const { search } = setup(['<p>alpha</p>']);
    search.open();
    type(search, 'alpha');
    search.close();
    expect(search.state.count).toBe(0);
    search.open();
    expect(search.state.count).toBe(1);
  });
});
