// Small CSS reader for the stylesheet's own tests. It understands exactly what the token files use:
// flat rules, one level of at-rule wrapping, comments. It is not a general CSS parser.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hslToRgb, mix, parseHex, type Rgb } from './palette';

export const STYLES_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(STYLES_DIR, '../../..');

export interface Declaration {
  readonly file: string;
  /** Enclosing at-rule prelude (`@media (pointer: coarse)`), or '' at top level. */
  readonly at: string;
  /** Selector with whitespace normalised and double quotes turned into single quotes. */
  readonly selector: string;
  readonly name: string;
  readonly value: string;
}

export const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

export function cssFiles(): string[] {
  return fs
    .readdirSync(STYLES_DIR)
    .filter((name) => name.endsWith('.css'))
    .sort();
}

export const isTokenFile = (name: string): boolean => name.startsWith('tokens-');

export const readCss = (name: string): string => fs.readFileSync(path.join(STYLES_DIR, name), 'utf8');

/** Splits `a: b; c: d` on semicolons that are not inside parentheses or quotes. */
function splitDeclarations(body: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  const push = (end: number): void => {
    const text = body.slice(start, end).trim();
    const colon = text.indexOf(':');
    if (colon > 0) out.push([text.slice(0, colon).trim(), text.slice(colon + 1).trim().replace(/\s+/g, ' ')]);
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i] as string;
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth === 0) {
      push(i);
      start = i + 1;
    }
  }
  push(body.length);
  return out;
}

/** Every declaration of a flat stylesheet. Throws on nesting deeper than one at-rule. */
export function parseFlat(file: string, css: string = readCss(file)): Declaration[] {
  const text = stripComments(css);
  const out: Declaration[] = [];
  let i = 0;
  const readBlock = (at: string, end: number): void => {
    while (i < end) {
      const open = text.indexOf('{', i);
      if (open < 0 || open >= end) break;
      const prelude = text.slice(i, open).trim().replace(/\s+/g, ' ').replace(/"/g, "'");
      // Find the matching close brace, skipping quoted strings (data URLs contain braces rarely, quotes often).
      let depth = 1;
      let j = open + 1;
      let quote = '';
      for (; j < text.length && depth > 0; j++) {
        const ch = text[j] as string;
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
      const body = text.slice(open + 1, j - 1);
      if (prelude.startsWith('@')) {
        if (at) throw new Error(`${file}: nested at-rules are not supported (${prelude})`);
        i = open + 1;
        readBlock(prelude, j - 1);
      } else {
        if (body.includes('{')) throw new Error(`${file}: nested rule under "${prelude}"`);
        for (const [name, value] of splitDeclarations(body)) out.push({ file, at, selector: prelude, name, value });
      }
      i = j;
    }
  };
  readBlock('', text.length);
  return out;
}

export function tokenDeclarations(): Declaration[] {
  return cssFiles()
    .filter(isTokenFile)
    .flatMap((file) => parseFlat(file))
    .filter((d) => d.name.startsWith('--'));
}

/** Names the theme contract catalogues (dom-and-css.md 11.4). */
export function contractNames(): string[] {
  const doc = fs.readFileSync(path.join(REPO_ROOT, 'design/compat/dom-and-css.md'), 'utf8');
  const start = doc.indexOf('### 11.4');
  const end = doc.indexOf('### 11.5');
  if (start < 0 || end < start) throw new Error('section 11.4 not found');
  const names = new Set<string>();
  for (const match of doc.slice(start, end).matchAll(/`(--[a-z0-9-]+)`/g)) names.add(match[1] as string);
  return [...names];
}

// ---------------------------------------------------------------------------------------------
// Resolving a token to a colour, the way the browser would for `body.theme-<scheme>`
// ---------------------------------------------------------------------------------------------

const BODY_SELECTORS = new Set([':root', 'body', "body, [dir='ltr']", 'body, .mermaid']);

/** The custom properties in effect on a pointer-driven `body.theme-<scheme>`. */
export function schemeTokens(scheme: 'dark' | 'light', declarations: Declaration[] = tokenDeclarations()): Map<string, string> {
  const map = new Map<string, string>();
  for (const pass of ['body', 'scheme'] as const) {
    for (const d of declarations) {
      if (d.at) continue;
      const applies = pass === 'body' ? BODY_SELECTORS.has(d.selector) : d.selector === `.theme-${scheme}`;
      if (applies) map.set(d.name, d.value);
    }
  }
  return map;
}

export function substitute(value: string, tokens: Map<string, string>, seen: string[] = []): string {
  let out = value;
  for (let guard = 0; guard < 200; guard++) {
    const at = out.lastIndexOf('var(');
    if (at < 0) return out;
    // The innermost var() has no nested var() after it; find its closing parenthesis.
    let depth = 0;
    let end = at + 3;
    for (; end < out.length; end++) {
      if (out[end] === '(') depth++;
      else if (out[end] === ')' && --depth === 0) break;
    }
    const inner = out.slice(at + 4, end);
    const comma = inner.indexOf(',');
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inner.slice(comma + 1).trim();
    if (seen.includes(name)) throw new Error(`cycle through ${name}`);
    const declared = tokens.get(name);
    const replacement = declared !== undefined ? substitute(declared, tokens, [...seen, name]) : fallback;
    if (replacement === undefined) throw new Error(`${name} is not defined`);
    out = out.slice(0, at) + replacement + out.slice(end + 1);
  }
  throw new Error(`too many substitutions in ${value}`);
}

/** Evaluates `calc()` over plain sums and products of numbers that share one unit. */
function evalCalc(text: string): string {
  let out = text;
  for (let guard = 0; guard < 50 && out.includes('calc('); guard++) {
    out = out.replace(/calc\(([^()]*)\)/g, (_, expr: string) => {
      const unit = /%/.test(expr) ? '%' : '';
      const tokens = expr.replace(/%/g, '').trim().split(/\s+/);
      let total = Number(tokens[0]);
      for (let i = 1; i < tokens.length; i += 2) {
        const operand = Number(tokens[i + 1]);
        if (tokens[i] === '+') total += operand;
        else if (tokens[i] === '-') total -= operand;
        else if (tokens[i] === '*') total *= operand;
        else throw new Error(`unsupported calc: ${expr}`);
      }
      return `${total}${unit}`;
    });
  }
  return out;
}

/** An opaque colour as RGB, or null when the value is not one this reader understands. */
export function toRgb(value: string): Rgb | null {
  const text = evalCalc(value.trim());
  if (/^#[0-9a-f]{3}$|^#[0-9a-f]{6}$/i.test(text)) return parseHex(text);
  const hsl = /^hsla?\(\s*([\d.+-]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/.exec(text);
  if (hsl) return hslToRgb(((Number(hsl[1]) % 360) + 360) % 360, Number(hsl[2]) / 100, Number(hsl[3]) / 100);
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(text);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
}

/** A colour with its alpha: `hsla(h, s%, l%, a)`, `rgba(r, g, b, a)`, or any opaque form (alpha 1). */
export function toRgba(value: string): { rgb: Rgb; alpha: number } | null {
  const text = evalCalc(value.trim());
  const opaque = toRgb(text);
  if (opaque) return { rgb: opaque, alpha: 1 };
  const hsla = /^hsla\(\s*([\d.+-]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)\s*\)$/.exec(text);
  if (hsla) return { rgb: hslToRgb(((Number(hsla[1]) % 360) + 360) % 360, Number(hsla[2]) / 100, Number(hsla[3]) / 100), alpha: Number(hsla[4]) };
  const rgba = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/.exec(text);
  if (rgba) return { rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])], alpha: Number(rgba[4]) };
  return null;
}

/** The colour a translucent token shows as when painted over an opaque one. */
export function resolveOver(name: string, backdrop: string, tokens: Map<string, string>): Rgb {
  const declared = tokens.get(name);
  if (declared === undefined) throw new Error(`${name} is not defined`);
  const value = substitute(declared, tokens);
  const color = toRgba(value);
  if (!color) throw new Error(`${name} resolves to "${value}", which this reader cannot composite`);
  return mix(color.rgb, resolveColor(backdrop, tokens), color.alpha);
}

export function resolveColor(name: string, tokens: Map<string, string>): Rgb {
  const declared = tokens.get(name);
  if (declared === undefined) throw new Error(`${name} is not defined`);
  const value = substitute(declared, tokens);
  const rgb = toRgb(value);
  if (!rgb) throw new Error(`${name} resolves to "${value}", which is not an opaque colour`);
  return rgb;
}
