// @vitest-environment node
// The colours written as literals where no stylesheet can reach (index.html before the first
// frame, the web app manifest) must stay equal to the themes' note background.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT, tokenDeclarations } from '../styles/css-test-utils';

const declarations = tokenDeclarations();

/** The literal a custom property resolves to under a theme class, following `var()` references. */
function resolve(name: string, theme: '.theme-dark' | '.theme-light'): string {
  const found = declarations.filter((d) => d.name === name && d.at === '' && (d.selector.includes(theme) || d.selector === 'body'));
  const declaration = found.find((d) => d.selector.includes(theme)) ?? found[0];
  if (!declaration) throw new Error(`${name} is not declared for ${theme}`);
  const reference = /^var\((--[a-z0-9-]+)\)$/.exec(declaration.value);
  return reference ? resolve(reference[1] as string, theme) : declaration.value.toLowerCase();
}

const dark = resolve('--background-primary', '.theme-dark');
const light = resolve('--background-primary', '.theme-light');
const html = fs.readFileSync(path.join(REPO_ROOT, 'web/index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'web/public/manifest.webmanifest'), 'utf8'));

describe('colours outside the stylesheet', () => {
  it('resolves the note background of both themes to hex literals', () => {
    expect(dark).toMatch(/^#[0-9a-f]{6}$/);
    expect(light).toMatch(/^#[0-9a-f]{6}$/);
    expect(dark).not.toBe(light);
  });

  it('index.html declares the theme colour of each scheme', () => {
    expect(html).toContain(`<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${dark}" />`);
    expect(html).toContain(`<meta name="theme-color" media="(prefers-color-scheme: light)" content="${light}" />`);
  });

  it('the splash of index.html is painted on the same ground in both themes', () => {
    expect(html).toContain(`html { background-color: ${dark}; }`);
    expect(html).toContain(`html:has(body.theme-light) { background-color: ${light}; }`);
    expect(html).toMatch(new RegExp(`\\.app-splash \\{[^}]*background-color: ${dark};`));
    expect(html).toMatch(new RegExp(`\\.theme-light > \\.app-splash \\{[^}]*background-color: ${light};`));
  });

  it('the manifest uses the dark ground for the launch screen and the title bar', () => {
    expect(manifest.background_color).toBe(dark);
    expect(manifest.theme_color).toBe(dark);
  });
});

describe('web app manifest', () => {
  it('has what Chrome and Safari need to offer installation', () => {
    expect(manifest.name).toBe('HakDoc');
    expect(manifest.short_name).toBe('HakDoc');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    const icons: Array<{ src: string; sizes: string; purpose: string }> = manifest.icons;
    expect(icons.some((icon) => icon.sizes === '192x192' && icon.purpose === 'any')).toBe(true);
    expect(icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'any')).toBe(true);
    expect(icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable')).toBe(true);
  });

  it('every icon it and index.html name exists with the stated size', () => {
    const size = (file: string): string => {
      const data = fs.readFileSync(path.join(REPO_ROOT, 'web/public', file));
      // PNG: width and height are the two big-endian integers after the IHDR tag.
      return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
    };
    for (const icon of manifest.icons as Array<{ src: string; sizes: string }>) expect(`${icon.src} ${size(icon.src)}`).toBe(`${icon.src} ${icon.sizes}`);
    for (const match of html.matchAll(/<link rel="apple-touch-icon"(?: sizes="(\d+x\d+)")? href="([^"]+)"/g)) {
      expect(`${match[2]} ${size(match[2] as string)}`).toBe(`${match[2]} ${match[1] ?? '180x180'}`);
    }
    expect(fs.existsSync(path.join(REPO_ROOT, 'web/public/icons/favicon.svg'))).toBe(true);
  });

  it('page zoom is off and the page covers the notch', () => {
    const viewport = /<meta name="viewport" content="([^"]+)"/.exec(html)?.[1] ?? '';
    expect(viewport).toContain('viewport-fit=cover');
    expect(viewport).toContain('maximum-scale=1');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
  });
});
