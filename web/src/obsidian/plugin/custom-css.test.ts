import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import { compareVersions, resolveVersion, setRegistryEndpoints, stripSourceMap } from './registry';
import { Notice } from './testing/fake-ui';
import { createTestApp, pluginFiles, pluginSource, tick } from './testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */
const RAW = 'https://raw.githubusercontent.com';
const GH = 'https://github.com';

beforeEach(() => {
  (window as any).pluginLog = [];
  Notice.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const THEME_FILES = {
  '.obsidian/appearance.json': JSON.stringify({ cssTheme: 'Moon', enabledCssSnippets: ['zeta', 'alpha', 'gone'] }),
  '.obsidian/themes/Moon/manifest.json': JSON.stringify({ name: 'Moon', version: '1.0.0', author: 'Someone' }),
  '.obsidian/themes/Moon/theme.css': '/* Moon theme */\nbody { --moon: 1; }\n',
  '.obsidian/themes/Mismatch/manifest.json': JSON.stringify({ name: 'Another name' }),
  '.obsidian/themes/Mismatch/theme.css': 'body {}',
  '.obsidian/themes/NoCss/manifest.json': JSON.stringify({ name: 'NoCss' }),
  '.obsidian/themes/Legacy.css': '.legacy {}',
  '.obsidian/snippets/zeta.css': '.zeta {}',
  '.obsidian/snippets/alpha.css': '.alpha {}',
  '.obsidian/snippets/off.css': '.off {}',
  '.obsidian/snippets/.hidden.css': '.hidden {}',
  '.obsidian/snippets/notes.txt': 'not a snippet',
};

describe('CustomCss (plugin-loader §6.5, vault-format §1.10, dom-and-css §2.2)', () => {
  it('puts the theme element in head at construction, before anything is loaded', async () => {
    const { app } = await createTestApp({ construct: true });
    expect(app.customCss.styleEl.parentNode).toBe(document.head);
    expect(app.customCss.styleEl.getAttribute('type')).toBe('text/css');
    expect(app.customCss.styleEl.textContent).toBe('');
  });

  it('loads the configured theme and the enabled snippets as style elements, in order, with the original text', async () => {
    const { app, workspace } = await createTestApp({ files: THEME_FILES });
    await app.customCss.loaded;
    const css = app.customCss;
    expect(css.theme).toBe('Moon');
    expect(Object.keys(css.themes)).toEqual(['Moon']);
    expect(css.themes.Moon).toMatchObject({ name: 'Moon', version: '1.0.0', author: 'Someone' });
    expect(css.oldThemes).toEqual(['Legacy']);
    expect(css.snippets).toEqual(['alpha', 'off', 'zeta']);
    expect([...css.enabledSnippets].sort()).toEqual(['alpha', 'gone', 'zeta']);
    expect(css.styleEl.textContent).toBe('/* Moon theme */\nbody { --moon: 1; }\n');
    const styles = [...document.head.querySelectorAll('style')];
    const index = styles.indexOf(css.styleEl);
    // Alphabetical snippet order, whatever the order in the config.
    expect(styles.slice(index + 1).map((el) => el.textContent)).toEqual(['.alpha {}', '.zeta {}']);
    expect(css.extraStyleEls).toEqual(styles.slice(index + 1));
    expect(workspace.log).toContain('css-change');
    expect(css.csscache.get('.obsidian/themes/Moon/theme.css')).toBe(css.styleEl.textContent);
    expect(css.isThemeInstalled('Moon')).toBe(true);
    expect(css.isThemeInstalled('Legacy')).toBe(true);
    expect(css.isThemeInstalled('Mismatch')).toBe(false);
    expect([css.getThemeFolder(), css.getSnippetsFolder(), css.getThemePath('X'), css.getSnippetPath('y')]).toEqual([
      '.obsidian/themes',
      '.obsidian/snippets',
      '.obsidian/themes/X/theme.css',
      '.obsidian/snippets/y.css',
    ]);
  });

  it('keeps plugin stylesheets before the theme and snippets after it', async () => {
    const { app } = await createTestApp({
      files: { ...THEME_FILES, ...pluginFiles('styled', pluginSource(''), { 'styles.css': '.from-plugin {}' }), '.obsidian/community-plugins.json': '["styled"]' },
    });
    await app.customCss.loaded;
    expect([...document.head.querySelectorAll('style')].map((el) => el.textContent?.trim().slice(0, 14))).toEqual(['.from-plugin {', '/* Moon theme ', '.alpha {}', '.zeta {}']);
  });

  it('fires css-change without an argument (Style Settings marks its own with one)', async () => {
    const { app } = await createTestApp({ files: THEME_FILES });
    await app.customCss.loaded;
    const seen: unknown[][] = [];
    app.workspace.on('css-change', (...args: unknown[]) => seen.push(args));
    app.customCss.setTheme('Legacy');
    await tick(10);
    expect(seen).toEqual([[]]);
    expect(app.customCss.styleEl.textContent).toBe('.legacy {}');
    expect(app.vault.config.cssTheme).toBe('Legacy');
    app.customCss.setTheme('');
    await tick(10);
    expect(app.customCss.styleEl.textContent).toBe('');
  });

  it('enables and disables snippets, storing the names sorted', async () => {
    const { app } = await createTestApp({ files: THEME_FILES });
    await app.customCss.loaded;
    app.customCss.setCssEnabledStatus('off', true);
    app.customCss.setCssEnabledStatus('gone', false);
    await tick(10);
    expect(app.vault.config.enabledCssSnippets).toEqual(['alpha', 'off', 'zeta']);
    expect(app.customCss.extraStyleEls.map((el: HTMLElement) => el.textContent)).toEqual(['.alpha {}', '.off {}', '.zeta {}']);
    app.customCss.setCssEnabledStatus('alpha', false);
    await tick(10);
    expect(app.customCss.extraStyleEls.map((el: HTMLElement) => el.textContent)).toEqual(['.off {}', '.zeta {}']);
  });

  it('follows the config when another client changes theme or snippets', async () => {
    const { app, vault } = await createTestApp({ files: THEME_FILES });
    await app.customCss.loaded;
    vault.setConfig('cssTheme', '');
    vault.setConfig('enabledCssSnippets', ['off']);
    await tick(10);
    expect(app.customCss.styleEl.textContent).toBe('');
    expect(app.customCss.extraStyleEls.map((el: HTMLElement) => el.textContent)).toEqual(['.off {}']);
  });

  it('reloads a theme or snippet file that changed on the server', async () => {
    const { app, adapter, workspace } = await createTestApp({ files: THEME_FILES });
    await app.customCss.loaded;
    workspace.log.length = 0;
    adapter.externalWrite('.obsidian/themes/Moon/theme.css', 'body { --moon: 2; }');
    adapter.externalWrite('.obsidian/snippets/alpha.css', '.alpha { color: red; }');
    adapter.externalWrite('.obsidian/snippets/new.css', '.new {}');
    await tick(300);
    expect(app.customCss.styleEl.textContent).toBe('body { --moon: 2; }');
    expect(app.customCss.extraStyleEls[0].textContent).toBe('.alpha { color: red; }');
    expect(app.customCss.snippets).toContain('new');
    expect(workspace.log).toEqual(['css-change']);
  });

  it('switches all custom CSS off and on again', async () => {
    const { app } = await createTestApp({ files: THEME_FILES });
    await app.customCss.loaded;
    app.customCss.globallyDisable();
    await tick(10);
    expect(app.customCss.disabled).toBe(true);
    expect(app.customCss.styleEl.textContent).toBe('');
    expect(app.customCss.extraStyleEls).toEqual([]);
    app.customCss.globallyEnable();
    await tick(10);
    expect(app.customCss.styleEl.textContent).toContain('--moon');
    expect(app.customCss.extraStyleEls).toHaveLength(2);
  });

  it('does not let a load that started earlier undo globallyDisable', async () => {
    // The trust question: the first load is still reading files when custom CSS is switched off.
    const test = await createTestApp({ files: THEME_FILES, construct: true });
    const read = test.adapter.read.bind(test.adapter);
    test.adapter.read = async (path: string) => {
      const text = await read(path);
      if (path.endsWith('.css')) await tick(30);
      return text;
    };
    await test.app.boot();
    test.app.customCss.globallyDisable();
    await test.app.customCss.loaded;
    await tick(100);
    expect(test.app.customCss.styleEl.textContent).toBe('');
    expect(test.app.customCss.extraStyleEls).toEqual([]);
    expect(document.head.querySelectorAll('style')).toHaveLength(1);
    test.app.customCss.globallyEnable();
    await tick(100);
    expect(test.app.customCss.styleEl.textContent).toContain('--moon');
    expect(test.app.customCss.extraStyleEls).toHaveLength(2);
  });

  it('keeps only the newest snippet selection when toggles overlap', async () => {
    const test = await createTestApp({ files: THEME_FILES });
    await test.app.customCss.loaded;
    const read = test.adapter.read.bind(test.adapter);
    let delay = 40;
    test.adapter.read = async (path: string) => {
      const wait = delay;
      delay = 0;
      const text = await read(path);
      await tick(wait);
      return text;
    };
    test.app.customCss.csscache.clear();
    test.app.customCss.setCssEnabledStatus('off', true);
    test.app.customCss.setCssEnabledStatus('off', false);
    await tick(120);
    expect(test.app.customCss.extraStyleEls.map((el: HTMLElement) => el.textContent)).toEqual(['.alpha {}', '.zeta {}']);
  });

  it('reports dark mode from the body class', async () => {
    const { app } = await createTestApp();
    document.body.classList.add('theme-dark');
    expect(app.customCss.isDarkMode()).toBe(true);
    document.body.classList.remove('theme-dark');
    expect(app.customCss.isDarkMode()).toBe(false);
  });
});

describe('theme installation (vault-format §5.5)', () => {
  const entry = { name: 'Sun', author: 'Ann', repo: 'ann/sun' };

  it('installs from the release, activates on request, and never posts anything', async () => {
    const { app, adapter, api } = await createTestApp();
    await app.customCss.loaded;
    const manifest = JSON.stringify({ name: 'Sun', version: '2.1.0', minAppVersion: '1.0.0' });
    api.routes = {
      [`${RAW}/ann/sun/HEAD/manifest.json`]: manifest,
      [`${GH}/ann/sun/releases/download/2.1.0/manifest.json`]: manifest,
      [`${GH}/ann/sun/releases/download/2.1.0/theme.css`]: 'body { --sun: 1; }',
    };
    adapter.seed('.obsidian/themes/Sun.css', '.old-legacy-file {}');
    await app.customCss.installTheme(entry, true);
    await tick(10);
    expect(adapter.files.get('.obsidian/themes/Sun/theme.css')?.data).toBe('body { --sun: 1; }');
    expect(adapter.files.get('.obsidian/themes/Sun/manifest.json')?.data).toBe(manifest);
    expect(adapter.files.has('.obsidian/themes/Sun.css')).toBe(false);
    expect(app.customCss.themes.Sun.version).toBe('2.1.0');
    expect(app.customCss.theme).toBe('Sun');
    expect(app.customCss.styleEl.textContent).toBe('body { --sun: 1; }');
    expect(api.requested.every((url: string) => url.startsWith(RAW) || url.startsWith(GH))).toBe(true);

    await app.customCss.removeTheme('Sun');
    await tick(10);
    expect(adapter.files.has('.obsidian/themes/Sun/theme.css')).toBe(false);
    expect(app.customCss.theme).toBe('');
    expect(app.vault.config.cssTheme).toBe('');
  });

  it('falls back to the files at HEAD when the release has no assets', async () => {
    const { app, adapter, api } = await createTestApp();
    const manifest = JSON.stringify({ name: 'Sun', version: '1.0.0' });
    api.routes = { [`${RAW}/ann/sun/HEAD/manifest.json`]: manifest, [`${RAW}/ann/sun/HEAD/theme.css`]: '.head {}' };
    await app.customCss.installTheme(entry, false);
    expect(adapter.files.get('.obsidian/themes/Sun/theme.css')?.data).toBe('.head {}');
    expect(app.customCss.theme).toBe('');
  });

  it('installs a legacy theme from obsidian.css with a synthesised manifest', async () => {
    const { app, adapter, api } = await createTestApp();
    api.routes = { [`${RAW}/ann/sun/HEAD/obsidian.css`]: '.legacy {}' };
    await app.customCss.installTheme(entry, false);
    expect(adapter.files.get('.obsidian/themes/Sun/theme.css')?.data).toBe('.legacy {}');
    expect(adapter.files.get('.obsidian/themes/Sun/manifest.json')?.data).toBe(JSON.stringify({ name: 'Sun', version: '0.0.0', minAppVersion: '0.16.0', author: 'Ann' }, null, 4));
  });

  it('refuses a manifest of another name and names that could leave the themes folder', async () => {
    const { app, adapter, api } = await createTestApp();
    api.routes = { [`${RAW}/ann/sun/HEAD/manifest.json`]: JSON.stringify({ name: 'Other', version: '1.0.0' }), [`${RAW}/ann/sun/HEAD/theme.css`]: '.x {}' };
    await expect(app.customCss.installTheme(entry, false)).rejects.toThrow('expected “Sun”');
    await expect(app.customCss.installTheme({ name: '../evil', author: '', repo: 'a/b' }, false)).rejects.toThrow('Invalid theme name');
    expect([...adapter.files.keys()].filter((path) => path.includes('themes'))).toEqual([]);
  });
});

describe('the registry client (vault-format §5)', () => {
  it('compares versions numerically, treating an unparsable right-hand side as "not newer"', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('0.9', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', 'garbage')).toBe(0);
    expect(compareVersions('garbage', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0-beta', '1.9.0')).toBeGreaterThan(0);
  });

  it('resolves the version to install, through versions.json when the head needs a newer app', async () => {
    const { api } = await createTestApp();
    expect(await resolveVersion('a/b', { version: '3.0.0' }, '1.15.1')).toBe('3.0.0');
    expect(await resolveVersion('a/b', { version: '3.0.0', minAppVersion: '1.15.1' }, '1.15.1')).toBe('3.0.0');
    api.routes = { [`${RAW}/a/b/HEAD/versions.json`]: JSON.stringify({ '1.0.0': '0.9.0', '2.5.0': '1.15.0', '2.10.0': '1.15.1', '3.0.0': '1.16.0', odd: 'x' }) };
    expect(await resolveVersion('a/b', { version: '3.0.0', minAppVersion: '1.16.0' }, '1.15.1')).toBe('2.10.0');
    api.routes = {};
    expect(await resolveVersion('a/b', { version: '3.0.0', minAppVersion: '1.16.0' }, '1.15.1')).toBeNull();
    api.routes = { [`${RAW}/a/b/HEAD/versions.json`]: JSON.stringify({ '3.0.0': '1.16.0' }) };
    expect(await resolveVersion('a/b', { version: '3.0.0', minAppVersion: '1.16.0' }, '1.15.1')).toBeNull();
  });

  it('strips inline base64 source maps only', () => {
    expect(stripSourceMap('a();\n//# sourceMappingURL=data:application/json;base64,AAAA\nb();\n')).toBe('a();\nb();\n');
    expect(stripSourceMap('a();\n//# sourceMappingURL=main.js.map\n')).toBe('a();\n//# sourceMappingURL=main.js.map\n');
  });

  it('can be pointed at other origins', async () => {
    const { app, api } = await createTestApp({ files: pluginFiles('alpha', pluginSource('')) });
    setRegistryEndpoints({ raw: 'http://stub', github: 'http://stub' });
    api.routes = { 'http://stub/obsidianmd/obsidian-releases/HEAD/community-plugins.json': '[]' };
    await app.plugins.checkForUpdates(true);
    expect(api.requested).toEqual(['http://stub/obsidianmd/obsidian-releases/HEAD/community-plugins.json']);
  });
});

describe('plugin installation (plugin-loader §2.5, vault-format §5.2)', () => {
  const manifest = { id: 'hello', name: 'Hello', version: '1.1.0', minAppVersion: '1.0.0', author: 'Bob', description: 'Says hello' };
  const main = (text: string): string => pluginSource(`log.push('${text}');`, `onUserEnable() { window.pluginLog.push('user-enable'); }`);
  const release = (version: string, code: string, css?: string): Record<string, string | number> => ({
    [`${GH}/bob/hello/releases/download/${version}/manifest.json`]: JSON.stringify({ ...manifest, version }),
    [`${GH}/bob/hello/releases/download/${version}/main.js`]: `${code}\n//# sourceMappingURL=data:application/json;base64,e30=\n`,
    ...(css === undefined ? {} : { [`${GH}/bob/hello/releases/download/${version}/styles.css`]: css }),
  });

  it('writes main.js, styles.css and the manifest, without enabling anything', async () => {
    const { app, adapter, api } = await createTestApp({ files: { '.obsidian/plugins/hello/data.json': '{"stale":true}', '.obsidian/plugins/hello/data.json.bak': 'older' } });
    api.routes = release('1.1.0', main('v1.1'), '.hello {}');
    await app.plugins.installPlugin('bob/hello', '1.1.0', manifest);
    const dir = '.obsidian/plugins/hello';
    const mainJs = adapter.files.get(`${dir}/main.js`)!.data;
    expect(mainJs).toContain("log.push('v1.1')");
    expect(mainJs).not.toContain('sourceMappingURL');
    expect(mainJs.endsWith('/* nosourcemap */')).toBe(true);
    expect(adapter.files.get(`${dir}/styles.css`)!.data).toBe('.hello {}');
    expect(JSON.parse(adapter.files.get(`${dir}/manifest.json`)!.data).version).toBe('1.1.0');
    // A stale data file of an earlier installation is moved aside, replacing an older backup.
    expect(adapter.files.has(`${dir}/data.json`)).toBe(false);
    expect(adapter.files.get(`${dir}/data.json.bak`)!.data).toBe('{"stale":true}');
    expect(app.plugins.manifests.hello).toMatchObject({ version: '1.1.0', dir });
    expect(app.plugins.plugins.hello).toBeUndefined();
    expect(app.plugins.enabledPlugins.has('hello')).toBe(false);
    expect((window as any).pluginLog).toEqual([]);
    expect(app.plugins.isInstalled('hello')).toBe(true);
    expect(app.plugins.isInstalled('hello', '9.9.9')).toBe(false);
  });

  it('restarts a running plugin on the new code as a user-initiated enable, keeping its data', async () => {
    const { app, adapter, api } = await createTestApp({
      files: { ...pluginFiles('hello', main('v1.0'), { 'styles.css': '.old {}', 'data.json': '{"keep":1}' }, manifest), '.obsidian/community-plugins.json': '["hello"]' },
    });
    expect((window as any).pluginLog).toEqual(['v1.0']);
    const before = app.plugins.plugins.hello;
    // The new release has no stylesheet: the old one goes.
    api.routes = release('2.0.0', main('v2.0'));
    await app.plugins.installPlugin('bob/hello', '2.0.0', { ...manifest, version: '2.0.0' });
    expect((window as any).pluginLog).toEqual(['v1.0', 'v2.0', 'user-enable']);
    expect(app.plugins.plugins.hello).not.toBe(before);
    expect(app.plugins.plugins.hello.manifest.version).toBe('2.0.0');
    expect(adapter.files.has('.obsidian/plugins/hello/styles.css')).toBe(false);
    expect(adapter.files.get('.obsidian/plugins/hello/data.json')!.data).toBe('{"keep":1}');
  });

  it('rejects a release whose manifest describes another plugin, and ids that are not ids', async () => {
    const { app, adapter, api } = await createTestApp();
    api.routes = {
      [`${GH}/bob/hello/releases/download/1.1.0/manifest.json`]: JSON.stringify({ ...manifest, id: 'something-else' }),
      [`${GH}/bob/hello/releases/download/1.1.0/main.js`]: 'x',
    };
    await expect(app.plugins.installPlugin('bob/hello', '1.1.0', manifest)).rejects.toThrow('does not describe the plugin “hello”');
    await expect(app.plugins.installPlugin('bob/hello', '1.1.0', { ...manifest, id: '../../evil' })).rejects.toThrow('Invalid plugin id');
    expect([...adapter.files.keys()].filter((path) => path.includes('plugins/'))).toEqual([]);
  });

  it('fails without writing anything when main.js cannot be downloaded', async () => {
    const { app, adapter, api } = await createTestApp();
    api.routes = { [`${GH}/bob/hello/releases/download/1.1.0/manifest.json`]: JSON.stringify(manifest) };
    await expect(app.plugins.installPlugin('bob/hello', '1.1.0', manifest)).rejects.toThrow('status 404');
    expect(adapter.files.has('.obsidian/plugins/hello/manifest.json')).toBe(false);
  });

  it('finds updates for installed registry plugins and uninstalls completely', async () => {
    const { app, adapter, api } = await createTestApp({
      files: { ...pluginFiles('hello', main('v1.0'), { 'data.json': '{}' }, { ...manifest, version: '1.0.0' }), '.obsidian/community-plugins.json': '["hello"]' },
    });
    api.routes = {
      [`${RAW}/obsidianmd/obsidian-releases/HEAD/community-plugins.json`]: JSON.stringify([
        { id: 'hello', name: 'Hello', author: 'Bob', description: '', repo: 'bob/hello' },
        { id: 'not-installed', name: 'N', author: '', description: '', repo: 'x/y' },
      ]),
      [`${RAW}/bob/hello/HEAD/manifest.json`]: JSON.stringify({ ...manifest, version: '1.4.0' }),
    };
    await app.plugins.checkForUpdates(false);
    expect(app.plugins.updates).toEqual({ hello: { repo: 'bob/hello', version: '1.4.0', manifest: { ...manifest, version: '1.4.0' } } });
    expect(Notice.messages).toContain('1 plugin update(s) available.');
    expect(app.plugins.lastUpdateCheck).toBeGreaterThan(0);
    expect(api.requested.some((url: string) => url.includes('x/y'))).toBe(false);

    await app.plugins.uninstallPlugin('hello');
    expect([...adapter.files.keys()].filter((path) => path.startsWith('.obsidian/plugins/hello'))).toEqual([]);
    expect(app.plugins.manifests.hello).toBeUndefined();
    expect(app.plugins.plugins.hello).toBeUndefined();
    expect(app.plugins.updates.hello).toBeUndefined();
    expect(app.plugins.enabledPlugins.has('hello')).toBe(false);
  });

  it('checks for updates on its own only when the switch is on and the last check is three days old', async () => {
    const { app, api } = await createTestApp({ files: pluginFiles('hello', main('v1.0'), {}, manifest) });
    api.routes = { [`${RAW}/obsidianmd/obsidian-releases/HEAD/community-plugins.json`]: '[]' };
    await app.plugins.checkForUpdatesIfDue();
    expect(api.requested).toEqual([]);
    app.plugins.setAutomaticUpdateCheck(true);
    expect(app.loadLocalStorage('plugin-automatically-check-for-updates')).toBe(true);
    window.dispatchEvent(new Event('focus'));
    await tick(10);
    expect(api.requested).toHaveLength(1);
    expect(Notice.messages).toEqual([]);
    // Checked a moment ago: not again.
    await app.plugins.checkForUpdatesIfDue();
    expect(api.requested).toHaveLength(1);
  });

  it('switches off a running plugin whose version the registry marks as broken', async () => {
    const { app, api } = await createTestApp({
      files: { ...pluginFiles('hello', main('v1.0'), {}, { ...manifest, version: '1.0.0' }), '.obsidian/community-plugins.json': '["hello"]' },
    });
    api.routes = { [`${RAW}/obsidianmd/obsidian-releases/HEAD/community-plugin-deprecation.json`]: JSON.stringify({ hello: ['1.0.0'] }) };
    await app.plugins.checkForDeprecations();
    expect(app.plugins.plugins.hello).toBeUndefined();
    expect(app.plugins.enabledPlugins.has('hello')).toBe(false);
    expect(app.plugins.isDeprecated('hello')).toBe(true);
    expect(await app.plugins.enablePlugin('hello', true)).toBe(false);
  });
});
