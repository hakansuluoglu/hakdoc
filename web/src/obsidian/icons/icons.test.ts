import { afterEach, describe, expect, it } from 'vitest';
import { APP_ICONS } from './app-icons';
import { addIcon, getIcon, getIconIds, removeIcon, setIcon } from './icons';
import { LEGACY_ALIASES, LEGACY_NULL_ALIASES } from './legacy-aliases';

const SVG_NS = 'http://www.w3.org/2000/svg';

const STROKED = {
  xmlns: SVG_NS,
  width: '24',
  height: '24',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
};

function expectStroked(svg: SVGSVGElement | null, label: string): void {
  expect(svg, label).not.toBeNull();
  for (const [name, value] of Object.entries(STROKED)) expect(svg?.getAttribute(name), `${label} ${name}`).toBe(value);
}

const registered: string[] = [];
function register(id: string, content: string): void {
  registered.push(id);
  addIcon(id, content);
}
afterEach(() => {
  for (const id of registered.splice(0)) removeIcon(id);
});

describe('getIcon — resolution order', () => {
  it('1. lucide-<name> is the Lucide icon, with the stroked attributes and class "svg-icon lucide-<name>"', () => {
    const svg = getIcon('lucide-search');
    expectStroked(svg, 'lucide-search');
    expect(svg?.namespaceURI).toBe(SVG_NS);
    expect(svg?.tagName.toLowerCase()).toBe('svg');
    expect(svg?.getAttribute('class')).toBe('svg-icon lucide-search');
    expect(svg?.innerHTML).toBe('<path d="m21 21-4.34-4.34"></path><circle cx="11" cy="11" r="8"></circle>');
    expect(svg?.firstElementChild?.namespaceURI).toBe(SVG_NS);
  });

  it('1. a lucide- id that misses returns null and does not fall through to the other branches', () => {
    expect(getIcon('lucide-no-such-icon')).toBeNull();
    // `sidebar-left` is an app id and `trash` a legacy alias; neither is a Lucide name.
    expect(getIcon('lucide-sidebar-left')).toBeNull();
    expect(getIcon('lucide-magnifying-glass')).toBeNull();
    register('lucide-custom', '<circle cx="50" cy="50" r="40"/>');
    expect(getIcon('lucide-custom')).toBeNull();
  });

  it('2. an addIcon id gives an svg with only the 0 0 100 100 viewBox and the content as inner markup', () => {
    register('my-icon', '<circle cx="50" cy="50" r="40" fill="currentColor"/>');
    const svg = getIcon('my-icon');
    expect(svg?.getAttribute('class')).toBe('svg-icon my-icon');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 100 100');
    expect(svg?.getAttributeNames().sort()).toEqual(['class', 'viewBox']);
    expect(svg?.innerHTML).toBe('<circle cx="50" cy="50" r="40" fill="currentColor"></circle>');
    expect(svg?.firstElementChild?.namespaceURI).toBe(SVG_NS);
  });

  it('2. addIcon wins over an app id, a legacy alias and a bare Lucide name', () => {
    for (const id of ['link', 'trash', 'search']) {
      register(id, '<rect width="100" height="100"/>');
      const svg = getIcon(id);
      expect(svg?.getAttribute('viewBox'), id).toBe('0 0 100 100');
      expect(svg?.getAttribute('class'), id).toBe(`svg-icon ${id}`);
      removeIcon(id);
      expect(getIcon(id)?.getAttribute('viewBox'), id).toBe('0 0 24 24');
    }
  });

  it('3. an app id gives a stroked svg classed with the id itself, ahead of the Lucide icon of the same name', () => {
    for (const id of ['link', 'help', 'dice', 'vault', 'right-triangle']) {
      const svg = getIcon(id);
      expectStroked(svg, id);
      expect(svg?.getAttribute('class'), id).toBe(`svg-icon ${id}`);
    }
    expect(getIcon('lucide-link')?.getAttribute('class')).toBe('svg-icon lucide-link');
  });

  it('4. a legacy alias resolves to its Lucide target and is classed lucide-<target>', () => {
    expect(getIcon('trash')?.getAttribute('class')).toBe('svg-icon lucide-trash-2');
    expect(getIcon('trash')?.innerHTML).toBe(getIcon('lucide-trash-2')?.innerHTML);
    // `folder` is the open folder; only lucide-folder is the closed one.
    expect(getIcon('folder')?.getAttribute('class')).toBe('svg-icon lucide-folder-open');
    expect(getIcon('folder')?.innerHTML).not.toBe(getIcon('lucide-folder')?.innerHTML);
    expect(getIcon('gear')?.getAttribute('class')).toBe('svg-icon lucide-settings');
  });

  it('4. a bare Lucide name behaves as lucide-<name>', () => {
    const svg = getIcon('arrow-left');
    expectStroked(svg, 'arrow-left');
    expect(svg?.getAttribute('class')).toBe('svg-icon lucide-arrow-left');
    expect(svg?.innerHTML).toBe(getIcon('lucide-arrow-left')?.innerHTML);
  });

  it('returns null for unknown ids, and ids are case-sensitive', () => {
    expect(getIcon('definitely-not-an-icon')).toBeNull();
    expect(getIcon('Search')).toBeNull();
    expect(getIcon('lucide-Search')).toBeNull();
    expect(getIcon('LINK')).toBeNull();
    expect(getIcon('')).toBeNull();
    expect(getIcon('constructor')).toBeNull();
    expect(getIcon('toString')).toBeNull();
    expect(getIcon(undefined as unknown as string)).toBeNull();
  });

  it('returns a fresh element on every call', () => {
    const a = getIcon('lucide-star');
    const b = getIcon('lucide-star');
    expect(a).not.toBe(b);
    a?.setAttribute('data-touched', '1');
    a?.firstElementChild?.remove();
    const c = getIcon('lucide-star');
    expect(c?.hasAttribute('data-touched')).toBe(false);
    expect(c?.innerHTML).toBe(b?.innerHTML);
  });
});

describe('Lucide coverage', () => {
  it('keeps the old Lucide names that plugins and callouts use, classed with the name that was asked for', () => {
    const oldNames = [
      'edit', 'edit-3', 'more-vertical', 'more-horizontal', 'check-circle-2', 'alert-triangle', 'check-square',
      'plus-circle', 'x-square', 'code-2', 'sort-asc', 'layout', 'columns', 'wand-2', 'box-select', 'terminal-square',
      'download-cloud', 'play-circle', 'stop-circle', 'file-audio', 'trash-2', 'pen-line', 'square-pen',
    ];
    for (const name of oldNames) {
      expect(getIcon(`lucide-${name}`)?.getAttribute('class'), name).toBe(`svg-icon lucide-${name}`);
      expect(getIcon(name)?.getAttribute('class'), name).toBe(`svg-icon lucide-${name}`);
    }
  });

  it("resolves the reference set's irregular spellings", () => {
    const irregular: Record<string, string> = {
      'calendar-x2': 'calendar-x-2',
      'file-x2': 'file-x-2',
      'grid-2x-2': 'grid-2x2',
      'grid-3x-3': 'grid-3x3',
      'grid-3x-2': 'grid-3x2',
      'user-x2': 'user-x-2',
      'columns-3cog': 'columns-3-cog',
      'link-2off': 'link-2-off',
      'map-pin-xinside': 'map-pin-x-inside',
    };
    for (const [name, packageName] of Object.entries(irregular)) {
      const svg = getIcon(`lucide-${name}`);
      expect(svg?.getAttribute('class'), name).toBe(`svg-icon lucide-${name}`);
      expect(svg?.innerHTML, name).toBe(getIcon(`lucide-${packageName}`)?.innerHTML);
    }
    // The loose match is only about hyphen placement, not about running words together.
    expect(getIcon('lucide-arrowleft')).toBeNull();
  });

  it('resolves the remaining reference ids the package spells with one more hyphen', () => {
    // Together with the nine above and `github` these are all the reference Lucide ids that are
    // not file names of the package (observed list: 1919 same names, 6 aliases, 10 to map).
    const irregular: Record<string, string> = {
      'file-xcorner': 'file-x-corner',
      'grid-2x-2check': 'grid-2x2-check',
      'grid-2x-2plus': 'grid-2x2-plus',
      'grid-2x-2x': 'grid-2x2-x',
      'mouse-pointer-2off': 'mouse-pointer-2-off',
      'navigation-2off': 'navigation-2-off',
    };
    for (const [name, packageName] of Object.entries(irregular)) {
      for (const id of [`lucide-${name}`, name]) {
        const svg = getIcon(id);
        expect(svg?.getAttribute('class'), id).toBe(`svg-icon lucide-${name}`);
        expect(svg?.innerHTML, id).toBe(getIcon(`lucide-${packageName}`)?.innerHTML);
      }
      // setIcon keeps an icon that is already there, also for these spellings.
      const el = document.createElement('div');
      setIcon(el, `lucide-${name}`);
      const first = el.firstChild;
      setIcon(el, `lucide-${name}`);
      expect(el.firstChild, name).toBe(first);
    }
  });

  it('never lets the hyphen-insensitive fallback override an exact name', () => {
    // `letters` and `letter-s` differ only in a hyphen and are different drawings.
    expect(getIcon('lucide-letters')?.innerHTML).not.toBe(getIcon('lucide-letter-s')?.innerHTML);
    expect(getIcon('lucide-letters')?.getAttribute('class')).toBe('svg-icon lucide-letters');
    expect(getIcon('lucide-letter-s')?.getAttribute('class')).toBe('svg-icon lucide-letter-s');
  });

  it('has a stand-in for github, which the package no longer ships', () => {
    expectStroked(getIcon('lucide-github'), 'lucide-github');
    expect(getIcon('github')?.getAttribute('class')).toBe('svg-icon lucide-github');
  });

  it('can draw every Lucide id it lists', () => {
    const ids = getIconIds().filter((id) => id.startsWith('lucide-'));
    expect(ids.length).toBeGreaterThan(2500);
    for (const id of ids) {
      const svg = getIcon(id);
      if (!svg || svg.childElementCount === 0) throw new Error(`${id} does not draw anything`);
    }
  });
});

describe('app-specific ids', () => {
  const expected = [
    // workspace chrome
    'sidebar-toggle-button-icon', 'sidebar-left', 'sidebar-right', 'tabs', 'tab-frame', 'right-triangle', 'left-arrow',
    'right-arrow', 'vault', 'open-vault', 'help', 'keyboard-toggle',
    // links and files
    'link', 'link-glyph', 'broken-link', 'links-coming-in', 'links-going-out', 'sheets-in-box', 'star-list',
    // editor toolbar glyphs
    'bracket-glyph', 'box-glyph', 'heading-glyph', 'question-mark-glyph', 'dice-glyph', 'dice', 'uppercase-lowercase-a',
    'check-small',
    // status
    'refresh-cw-off', 'sync-small', 'paused', 'experiment', 'discord',
    // canvas
    'stack-horizontal', 'stack-vertical', 'stretch-horizontal', 'stretch-vertical', 'distribute-space-horizontal',
    'distribute-space-vertical', 'zoom-to-selection', 'create-group', 'snap-to-object', 'line-horizontal', 'aspect-ratio',
    'rectangle-vertical-double',
  ];

  it('are exactly the 44 ids of the spec', () => {
    expect(expected.length).toBe(44);
    expect(Object.keys(APP_ICONS).sort()).toEqual([...expected].sort());
  });

  it('each draw a stroked 24-unit icon classed with its own id', () => {
    for (const id of expected) {
      const svg = getIcon(id);
      expectStroked(svg, id);
      expect(svg?.getAttribute('class'), id).toBe(`svg-icon ${id}`);
      expect(svg?.childElementCount, id).toBeGreaterThan(0);
      for (const child of Array.from(svg?.children ?? [])) expect(child.namespaceURI, id).toBe(SVG_NS);
    }
  });

  it('sidebar-toggle-button-icon has the two separately classed shapes', () => {
    const svg = getIcon('sidebar-toggle-button-icon');
    expect(svg?.querySelectorAll('.sidebar-toggle-icon-outer').length).toBe(1);
    expect(svg?.querySelectorAll('.sidebar-toggle-icon-inner').length).toBe(1);
    expect(svg?.childElementCount).toBe(2);
  });
});

describe('legacy aliases', () => {
  it('are the 128 Lucide-mapped pairs plus the 2 that resolve to nothing', () => {
    expect(Object.keys(LEGACY_ALIASES).length).toBe(128);
    expect(LEGACY_NULL_ALIASES.size).toBe(2);
    // No alias may shadow an app id: those must keep resolving to the app's drawing.
    for (const alias of Object.keys(LEGACY_ALIASES)) expect(Object.hasOwn(APP_ICONS, alias), alias).toBe(false);
  });

  it('each resolve to their target, classed lucide-<target>', () => {
    for (const [alias, target] of Object.entries(LEGACY_ALIASES)) {
      const svg = getIcon(alias);
      expectStroked(svg, alias);
      expect(svg?.getAttribute('class'), alias).toBe(`svg-icon lucide-${target}`);
    }
  });

  it('discord-filled and experiment-filled resolve to nothing', () => {
    expect(getIcon('discord-filled')).toBeNull();
    expect(getIcon('experiment-filled')).toBeNull();
  });
});

describe('addIcon / removeIcon', () => {
  it('re-registering an id replaces its drawing', () => {
    register('swap', '<circle r="1"/>');
    expect(getIcon('swap')?.firstElementChild?.tagName.toLowerCase()).toBe('circle');
    register('swap', '<rect width="1" height="1"/>');
    expect(getIcon('swap')?.firstElementChild?.tagName.toLowerCase()).toBe('rect');
  });

  it('removeIcon unregisters, and is harmless for unknown and built-in ids', () => {
    register('gone', '<circle r="1"/>');
    removeIcon('gone');
    expect(getIcon('gone')).toBeNull();
    removeIcon('never-registered');
    removeIcon('link');
    removeIcon('lucide-search');
    expect(getIcon('link')).not.toBeNull();
    expect(getIcon('lucide-search')).not.toBeNull();
  });

  it('accepts ids that are not valid class tokens', () => {
    register('my icon', '<circle r="1"/>');
    expect(getIcon('my icon')?.getAttribute('class')).toBe('svg-icon my icon');
  });

  it('takes a full <svg> document as content, as the typings example does', () => {
    register('nested', '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="40"/></svg>');
    const svg = getIcon('nested');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 100 100');
    expect(svg?.querySelector('svg > svg > circle')).not.toBeNull();
  });
});

describe('getIconIds', () => {
  it('lists Lucide ids with the prefix, then addIcon ids, then the app ids; aliases are not listed', () => {
    register('zz-custom-a', '<circle r="1"/>');
    register('zz-custom-b', '<circle r="1"/>');
    const ids = getIconIds();
    const firstCustom = ids.indexOf('zz-custom-a');
    const firstApp = ids.indexOf('sidebar-toggle-button-icon');
    expect(ids.slice(0, firstCustom).every((id) => id.startsWith('lucide-'))).toBe(true);
    expect(ids.slice(firstCustom, firstCustom + 2)).toEqual(['zz-custom-a', 'zz-custom-b']);
    expect(firstApp).toBe(firstCustom + 2);
    expect(ids.slice(firstApp)).toEqual(Object.keys(APP_ICONS));
    expect(ids).toContain('lucide-search');
    expect(ids).toContain('lucide-edit');
    expect(ids).not.toContain('magnifying-glass');
    expect(ids).not.toContain('trash');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('drops an id again after removeIcon', () => {
    register('temp-id', '<circle r="1"/>');
    expect(getIconIds()).toContain('temp-id');
    removeIcon('temp-id');
    expect(getIconIds()).not.toContain('temp-id');
  });
});

describe('setIcon', () => {
  it('appends the icon to an empty parent', () => {
    const el = document.createElement('div');
    setIcon(el, 'lucide-search');
    expect(el.childNodes.length).toBe(1);
    expect((el.firstChild as Element).getAttribute('class')).toBe('svg-icon lucide-search');
  });

  it('does nothing when the first child already is an svg carrying the id as a class', () => {
    const el = document.createElement('div');
    setIcon(el, 'lucide-search');
    const first = el.firstChild;
    el.appendChild(document.createElement('span'));
    setIcon(el, 'lucide-search');
    expect(el.firstChild).toBe(first);
    expect(el.childNodes.length).toBe(2);
  });

  it('replaces every time for an id that resolves to another class (bare name or alias)', () => {
    // The test is against the id as passed; `search` yields class lucide-search, so it never matches.
    const el = document.createElement('div');
    setIcon(el, 'search');
    const first = el.firstChild;
    setIcon(el, 'search');
    expect(el.childNodes.length).toBe(1);
    expect(el.firstChild).not.toBe(first);
    expect((el.firstChild as Element).getAttribute('class')).toBe('svg-icon lucide-search');
  });

  it('removes the first child, even a text node, and appends the icon at the end', () => {
    const el = document.createElement('div');
    el.append('label', document.createElement('b'), document.createElement('i'));
    setIcon(el, 'lucide-star');
    expect(Array.from(el.childNodes, (node) => node.nodeName.toLowerCase())).toEqual(['b', 'i', 'svg']);
  });

  it('with an unknown id removes the first child and adds nothing', () => {
    const el = document.createElement('div');
    el.append(document.createElement('b'), document.createElement('i'));
    setIcon(el, 'no-such-icon');
    expect(el.innerHTML).toBe('<i></i>');
    setIcon(el, 'no-such-icon');
    expect(el.innerHTML).toBe('');
    setIcon(el, 'no-such-icon');
    expect(el.innerHTML).toBe('');
  });

  it('swaps one icon for another', () => {
    const el = document.createElement('div');
    setIcon(el, 'lucide-star');
    setIcon(el, 'lucide-heart');
    expect(el.childNodes.length).toBe(1);
    expect((el.firstChild as Element).getAttribute('class')).toBe('svg-icon lucide-heart');
  });
});
