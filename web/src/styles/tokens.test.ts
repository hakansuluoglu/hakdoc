// @vitest-environment node
// The custom-property contract of design/compat/dom-and-css.md section 11: every catalogued name
// is defined, on the selectors themes expect, and nothing refers to a name that does not exist.
import { build } from 'esbuild';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contractNames, cssFiles, isTokenFile, parseFlat, readCss, STYLES_DIR, stripComments, tokenDeclarations } from './css-test-utils';

const declarations = tokenDeclarations();
const declared = new Set(declarations.map((d) => d.name));

/** Custom properties declared anywhere in the stylesheet, component-scoped ones included. */
const declaredAnywhere = new Set<string>(declared);
for (const file of cssFiles()) {
  for (const match of stripComments(readCss(file)).matchAll(/(?:^|[;{\s])(--[a-z0-9-]+)\s*:/g)) declaredAnywhere.add(match[1] as string);
}

describe('theme contract variables', () => {
  it('reads the whole catalogue of section 11.4', () => {
    expect(contractNames()).toHaveLength(1053);
  });

  it('defines every catalogued name in a token file', () => {
    const missing = contractNames().filter((name) => !declared.has(name));
    expect(missing).toEqual([]);
  });

  it('defines the properties the app sets from script on body (11.2)', () => {
    const fromScript = [
      '--zoom-factor', '--font-text-size', '--indent-size',
      '--font-interface-override', '--font-text-override', '--font-monospace-override', '--font-print-override',
      '--accent-h', '--accent-s', '--accent-l', '--text-on-accent',
      '--safe-area-inset-top', '--safe-area-inset-right', '--safe-area-inset-bottom', '--safe-area-inset-left', '--keyboard-height',
    ];
    expect(fromScript.filter((name) => !declared.has(name))).toEqual([]);
  });

  it('gives the component-scoped properties a default where a rule reads them (11.5)', () => {
    const scoped = [
      '--callout-color', '--callout-icon', '--list-padding-inline-start', '--list-marker-space', '--table-drag-handle-size',
      '--text-color', '--slider-fill-position', '--modal-sidebar-inset', '--setting-group-center-offset', '--modal-header-inset-top',
      '--pill-corner-shape', '--scroll-fade-offset-left', '--scroll-fade-offset-right', '--icon-color-focus', '--prompt-top', '--no-tooltip',
    ];
    expect(scoped.filter((name) => !declaredAnywhere.has(name))).toEqual([]);
  });

  it('declares tokens only on the selectors themes can match or beat', () => {
    const allowed = new Set([
      ':root', 'body', '.theme-dark', '.theme-light', '.is-mobile', '.is-phone', '.is-tablet',
      "body, [dir='ltr']", ".mod-rtl, [dir='rtl']", 'body, .mermaid',
    ]);
    const stray = declarations.filter((d) => !allowed.has(d.selector)).map((d) => `${d.file}: ${d.selector} { ${d.name} }`);
    expect(stray).toEqual([]);
    const media = new Set(declarations.map((d) => d.at).filter(Boolean));
    expect([...media].sort()).toEqual(['@media (pointer: coarse)', '@media print']);
  });

  it('declares the same names for both schemes', () => {
    const names = (selector: string): string[] => declarations.filter((d) => d.selector === selector && !d.at).map((d) => d.name).sort();
    expect(names('.theme-dark')).toEqual(names('.theme-light'));
  });

  it('prints the dark scheme with the light values', () => {
    const block = (selector: string, at: string): string[] => declarations.filter((d) => d.selector === selector && d.at === at).map((d) => `${d.name}: ${d.value}`);
    expect(block('.theme-dark', '@media print')).toEqual(block('.theme-light', ''));
  });

  it('keeps the two touch blocks identical', () => {
    const block = (selector: string, at: string): string[] => declarations.filter((d) => d.file === 'tokens-touch.css' && d.selector === selector && d.at === at).map((d) => `${d.name}: ${d.value}`);
    const coarseTablet = block('.is-tablet', '@media (pointer: coarse)');
    expect(coarseTablet.length).toBeGreaterThan(0);
    expect(block('.is-phone', '').slice(0, coarseTablet.length)).toEqual(coarseTablet);
  });

  it('never reads a custom property that nothing defines', () => {
    // Set from script on single elements, or read with a fallback on purpose.
    const elementLevel = new Set(['--animation-dur', '--dropdown-fitted-width', '--slider-fill-ratio']);
    const unknown = new Set<string>();
    for (const file of cssFiles()) {
      for (const match of stripComments(readCss(file)).matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*(,)?/g)) {
        const name = match[1] as string;
        if (!declaredAnywhere.has(name) && !elementLevel.has(name) && !match[2]) unknown.add(`${file}: ${name}`);
      }
    }
    expect([...unknown]).toEqual([]);
  });

  it('keeps the size and layer scales plugins measure with', () => {
    const body = new Map(declarations.filter((d) => d.selector === 'body').map((d) => [d.name, d.value]));
    for (const [name, px] of [['--size-2-1', 2], ['--size-2-3', 6], ['--size-4-1', 4], ['--size-4-4', 16], ['--size-4-12', 48], ['--size-4-18', 72]] as const) {
      expect(body.get(name)).toBe(`${px}px`);
    }
    const layers = ['cover', 'sidedock', 'status-bar', 'popover', 'slides', 'modal', 'notice', 'menu', 'tooltip', 'dragged-item'].map((name) => Number(body.get(`--layer-${name}`)));
    expect(layers).toEqual([...layers].sort((a, b) => a - b));
    expect(new Set(layers).size).toBe(layers.length);
  });
});

describe('stylesheet hygiene', () => {
  it('token files stay flat so this test can read them', () => {
    for (const file of cssFiles().filter(isTokenFile)) expect(() => parseFlat(file)).not.toThrow();
  });

  it('keeps colour literals inside the token files', () => {
    const offenders: string[] = [];
    for (const file of cssFiles().filter((name) => !isTokenFile(name))) {
      stripComments(readCss(file))
        .split('\n')
        .forEach((line, index) => {
          // Masks need an opaque stop; its colour is never seen.
          if (/mask/.test(line)) return;
          if (/#[0-9a-fA-F]{3,8}\b/.test(line.replace(/url\([^)]*\)/g, '')) || /\b(?:rgb|hsl)a?\(\s*[\d.]/.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it('bundles without warnings, in import order', async () => {
    const result = await build({ entryPoints: [path.join(STYLES_DIR, 'index.css')], bundle: true, write: false, logLevel: 'silent', target: ['chrome120', 'safari17'], outdir: 'out' });
    expect(result.warnings.map((w) => `${w.location?.file}:${w.location?.line} ${w.text}`)).toEqual([]);
    const css = result.outputFiles[0]?.text ?? '';
    expect(css.indexOf('--color-base-00')).toBeGreaterThan(-1);
    const imported = [...readCss('index.css').matchAll(/@import\s+'\.\/([^']+)'/g)].map((m) => m[1] as string);
    expect([...imported].sort()).toEqual(cssFiles().filter((name) => name !== 'index.css'));
    expect(imported.slice(0, imported.filter(isTokenFile).length).every(isTokenFile)).toBe(true);
  });

  it('never cancels the node-insert animation', () => {
    // `.node-insert-event` signals insertion through its animation (base/globals/node-inserted.css).
    for (const file of cssFiles()) {
      const css = stripComments(readCss(file));
      expect(css, file).not.toMatch(/animation(?:-name)?\s*:\s*none\s*!important/);
    }
  });
});
