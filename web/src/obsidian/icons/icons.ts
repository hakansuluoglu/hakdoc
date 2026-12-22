import type * as O from 'obsidian';
import { APP_ICONS, LUCIDE_SUBSTITUTES } from './app-icons';
import { LEGACY_ALIASES, LEGACY_NULL_ALIASES } from './legacy-aliases';
import { LUCIDE_ALIASES, LUCIDE_ICONS } from './lucide-data';

/*
 * Icons by id (design/compat/dom-and-css.md section 12). `getIcon(id)` resolves in this order:
 *
 *   1. `lucide-<name>`: the Lucide icon of that name, or null.
 *   2. an icon registered with `addIcon(id, content)`.
 *   3. one of the app's own ids (app-icons.ts).
 *   4. a legacy alias (legacy-aliases.ts) mapped to its Lucide name, else the id itself as a bare
 *      Lucide name; the element's class is then `lucide-<name>`, not the id that was asked for.
 *
 * Because of that order `folder` is the open-folder icon and `link`, `help`, `dice` are the app's
 * drawings; `lucide-folder`, `lucide-link` are Lucide's.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const LUCIDE_PREFIX = 'lucide-';

/** Attributes of every Lucide and app icon: a 24-unit grid drawn with round 2-unit strokes. */
const STROKED_ATTRIBUTES: ReadonlyArray<readonly [string, string]> = [
  ['xmlns', SVG_NS],
  ['width', '24'],
  ['height', '24'],
  ['viewBox', '0 0 24 24'],
  ['fill', 'none'],
  ['stroke', 'currentColor'],
  ['stroke-width', '2'],
  ['stroke-linecap', 'round'],
  ['stroke-linejoin', 'round'],
];

// ---------------------------------------------------------------------------------------------
// Lucide set
// ---------------------------------------------------------------------------------------------

/** name -> inner markup, for canonical names and aliases alike. Built on first use. */
let lucideBodies: Map<string, string> | null = null;
/** name without hyphens -> name, for the reference app's irregular spellings. Built on first miss. */
let lucideLoose: Map<string, string> | null = null;

function parseLines(data: string, visit: (name: string, rest: string) => void): void {
  for (const line of data.split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0) visit(line.slice(0, space), line.slice(space + 1));
  }
}

function lucide(): Map<string, string> {
  if (!lucideBodies) {
    const bodies = new Map<string, string>();
    parseLines(LUCIDE_ICONS, (name, body) => bodies.set(name, body));
    const alias = (name: string, target: string): void => {
      const body = bodies.get(target);
      if (body !== undefined && !bodies.has(name)) bodies.set(name, body);
    };
    parseLines(LUCIDE_ALIASES, alias);
    for (const [name, target] of Object.entries(LUCIDE_SUBSTITUTES)) alias(name, target);
    lucideBodies = bodies;
  }
  return lucideBodies;
}

/** Inner markup of a Lucide icon by name, or null. */
function lucideBody(name: string): string | null {
  const bodies = lucide();
  const exact = bodies.get(name);
  if (exact !== undefined) return exact;
  // The reference app's set spells a few names differently from the package (`calendar-x2` for
  // `calendar-x-2`, `grid-2x-2` for `grid-2x2`, `columns-3cog` for `columns-3-cog`). The exact
  // list is not public, so a name that misses is retried ignoring where its hyphens are.
  if (!name.includes('-') && !/\d/.test(name)) return null;
  if (!lucideLoose) {
    lucideLoose = new Map();
    for (const known of bodies.keys()) {
      const key = known.replaceAll('-', '');
      if (!lucideLoose.has(key)) lucideLoose.set(key, known);
    }
  }
  const loose = lucideLoose.get(name.replaceAll('-', ''));
  return loose === undefined ? null : (bodies.get(loose) ?? null);
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

/** Icons registered with `addIcon`: id -> the SVG content given. */
const customIcons = new Map<string, string>();

/** Parsed icons by resolved id; `getIcon` hands out clones. Emptied when the registry changes. */
const templates = new Map<string, SVGSVGElement>();

function createStroked(resolvedId: string, body: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [name, value] of STROKED_ATTRIBUTES) svg.setAttribute(name, value);
  // Not classList: an id is free text and may contain characters a class token cannot.
  svg.setAttribute('class', `svg-icon ${resolvedId}`);
  svg.innerHTML = body;
  return svg;
}

function createCustom(id: string, content: string): SVGSVGElement {
  // The addIcon contract: content is drawn in a 100-unit box and gets no stroke or fill from us.
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', `svg-icon ${id}`);
  svg.innerHTML = content;
  return svg;
}

function createLucide(name: string): SVGSVGElement | null {
  const body = lucideBody(name);
  return body === null ? null : createStroked(LUCIDE_PREFIX + name, body);
}

function build(id: string): SVGSVGElement | null {
  if (id.startsWith(LUCIDE_PREFIX)) return createLucide(id.slice(LUCIDE_PREFIX.length));

  const custom = customIcons.get(id);
  if (custom !== undefined) return createCustom(id, custom);

  if (Object.hasOwn(APP_ICONS, id)) {
    const icon = APP_ICONS[id];
    if (icon) {
      const body = 'body' in icon ? icon.body : lucideBody(icon.lucide);
      return body === null ? null : createStroked(id, body);
    }
  }

  if (LEGACY_NULL_ALIASES.has(id)) return null;
  return createLucide(Object.hasOwn(LEGACY_ALIASES, id) ? (LEGACY_ALIASES[id] as string) : id);
}

/** Registers `svgContent` (inner SVG markup for a `0 0 100 100` view box) under `iconId`. */
export function addIcon(iconId: string, svgContent: string): void {
  customIcons.set(iconId, svgContent);
  templates.delete(iconId);
}

/** A fresh `svg.svg-icon` element for the id, or null when no icon has that id. Ids are case-sensitive. */
export function getIcon(iconId: string): SVGSVGElement | null {
  if (typeof iconId !== 'string' || iconId === '') return null;
  let template = templates.get(iconId);
  if (template === undefined) {
    const built = build(iconId);
    if (built === null) return null;
    template = built;
    templates.set(iconId, template);
  }
  return template.cloneNode(true) as SVGSVGElement;
}

/** Every id that draws something: Lucide ids (with the `lucide-` prefix), then `addIcon` ids, then the app's own. */
export function getIconIds(): O.IconName[] {
  return [
    ...Array.from(lucide().keys(), (name) => LUCIDE_PREFIX + name).sort(),
    ...customIcons.keys(),
    ...Object.keys(APP_ICONS),
  ];
}

export function removeIcon(iconId: string): void {
  customIcons.delete(iconId);
  templates.delete(iconId);
}

/**
 * Shows the icon in `parent`. The observed behaviour is kept exactly, oddities included:
 * nothing happens when the first child already is an `svg` carrying `iconId` as a class; otherwise
 * the first child, whatever it is, is removed and the icon is appended at the end. An id without an
 * icon therefore removes the first child and adds nothing.
 */
export function setIcon(parent: HTMLElement, iconId: O.IconName): void {
  const first = parent.firstChild;
  if (first && first.nodeName.toLowerCase() === 'svg' && (first as Element).classList.contains(iconId)) return;
  if (first) parent.removeChild(first);
  const icon = getIcon(iconId);
  if (icon) parent.appendChild(icon);
}
