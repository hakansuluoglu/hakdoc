// The splash lives in web/index.html, outside the stylesheet, so nothing but these tests ties its
// colours and its element names to the rest.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REPO_ROOT, resolveColor, schemeTokens } from './css-test-utils';
import { toHex } from './palette';
import { CHROME_COLORS, rememberTheme, removeSplash, setSplashProgress, SPLASH_ID, THEME_STORAGE_KEY } from './splash';

const html = fs.readFileSync(path.join(REPO_ROOT, 'web/index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'web/public/manifest.webmanifest'), 'utf8')) as Record<string, string>;
const hex = (scheme: 'dark' | 'light', token: string): string => toHex(resolveColor(token, schemeTokens(scheme)));

function mountSplash(): HTMLElement {
  const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? '';
  document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, '');
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((el) => el.remove());
  document.head.createEl('meta', { attr: { name: 'theme-color', content: '#000000' } });
  return document.getElementById(SPLASH_ID) as HTMLElement;
}

describe('splash markup in index.html', () => {
  it('uses the surfaces of the stylesheet', () => {
    expect(CHROME_COLORS.dark.phone).toBe(hex('dark', '--background-primary'));
    expect(CHROME_COLORS.dark.tablet).toBe(hex('dark', '--tab-container-background'));
    expect(CHROME_COLORS.light.phone).toBe(hex('light', '--background-primary'));
    expect(CHROME_COLORS.light.tablet).toBe(hex('light', '--tab-container-background'));
    for (const scheme of ['dark', 'light'] as const) {
      expect(html).toContain(`background-color: ${CHROME_COLORS[scheme].phone};`);
      expect(html).toContain(CHROME_COLORS[scheme].tablet);
      expect(html).toContain(`color: ${hex(scheme, '--text-muted')};`);
    }
    expect(html).toContain(`background-color: ${hex('dark', '--interactive-accent')};`);
  });

  it('gives the installed app the same launch colours', () => {
    expect(manifest.background_color).toBe(CHROME_COLORS.dark.phone);
    expect(manifest.theme_color).toBe(CHROME_COLORS.dark.phone);
  });

  it('reads the key rememberTheme writes, before the app script', () => {
    expect(html).toContain(`localStorage.getItem('${THEME_STORAGE_KEY}')`);
    expect(html.indexOf(`id="${SPLASH_ID}"`)).toBeGreaterThan(-1);
    expect(html.indexOf(`id="${SPLASH_ID}"`)).toBeLessThan(html.indexOf('src="/src/main.ts"'));
    // Nothing is fetched to paint it.
    expect(/<head>[\s\S]*<\/head>/.exec(html)?.[0]).not.toMatch(/<link[^>]+rel="stylesheet"|@import|url\(/);
  });
});

describe('splash helpers', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useRealTimers();
  });

  it('shows progress and a message without changing the layout', () => {
    const splash = mountSplash();
    const track = splash.querySelector('.hakdoc-splash-progress') as HTMLElement;
    const bar = splash.querySelector('.hakdoc-splash-progress-bar') as HTMLElement;
    expect(track.classList.contains('is-visible')).toBe(false);
    setSplashProgress(0.42, 'Indexing notes');
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(bar.style.width).toBe('42%');
    expect(splash.querySelector('.hakdoc-splash-message')?.textContent).toBe('Indexing notes');
    setSplashProgress(7);
    expect(bar.style.width).toBe('100%');
    setSplashProgress(null);
    expect(track.classList.contains('is-visible')).toBe(false);
    expect(splash.querySelector('.hakdoc-splash-message')?.textContent).toBe('Indexing notes');
  });

  it('removes the splash after its fade, and tolerates a second call', async () => {
    vi.useFakeTimers();
    const splash = mountSplash();
    const done = removeSplash();
    expect(splash.classList.contains('is-leaving')).toBe(true);
    expect(splash.isConnected).toBe(true);
    vi.advanceTimersByTime(200);
    await done;
    expect(splash.isConnected).toBe(false);
    await expect(removeSplash()).resolves.toBeUndefined();
    expect(() => setSplashProgress(0.5, 'late')).not.toThrow();
  });

  it('remembers the scheme and recolours the browser chrome', () => {
    mountSplash();
    rememberTheme('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement.getAttribute('data-hakdoc-theme')).toBe('light');
    const content = document.querySelector('meta[name="theme-color"]')?.getAttribute('content');
    expect([CHROME_COLORS.light.phone, CHROME_COLORS.light.tablet]).toContain(content);
    rememberTheme('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });
});
