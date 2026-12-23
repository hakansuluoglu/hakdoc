import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import { Modal, Notice } from './testing/fake-ui';
import { createTestApp, pluginFiles, pluginSource, TEST_APP_ID, tick } from './testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */
const log = (): any[] => ((window as any).pluginLog ??= []);

beforeEach(() => {
  (window as any).pluginLog = [];
  Notice.reset();
  Modal.openModals = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

const enabled = (...ids: string[]): Record<string, string> => ({ '.obsidian/community-plugins.json': JSON.stringify(ids) });

describe('discovery (plugin-loader §2)', () => {
  it('keys manifests by id, adds dir, blanks an "obsidian" author and keeps unknown fields', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app } = await createTestApp({
      files: {
        ...pluginFiles('alpha', 'module.exports = class {};', {}, { author: 'Obsidian', custom: { keep: true } }),
        // Folder name and id differ: the manifest id is the key, the real folder is `dir`.
        '.obsidian/plugins/some-folder/manifest.json': JSON.stringify({ id: 'beta', name: 'Beta' }),
        '.obsidian/plugins/not-json/manifest.json': '{ nope',
        '.obsidian/plugins/bad-id/manifest.json': JSON.stringify({ id: '../evil', name: 'Evil' }),
        '.obsidian/plugins/empty-folder/readme.txt': 'no manifest here',
        '.obsidian/plugins/loose-file.json': '{}',
      },
    });
    await app.plugins.loadManifests();
    expect(Object.keys(app.plugins.manifests).sort()).toEqual(['alpha', 'beta']);
    expect(app.plugins.manifests.alpha).toMatchObject({ dir: '.obsidian/plugins/alpha', author: '', custom: { keep: true } });
    expect(app.plugins.manifests.beta).toMatchObject({ dir: '.obsidian/plugins/some-folder', author: '' });
    expect(app.plugins.getPluginFolder()).toBe('.obsidian/plugins');
    expect(app.plugins.getPluginManifest('alpha')).toBe(app.plugins.manifests.alpha);
    expect(app.plugins.getPluginManifest('missing')).toBeNull();
  });

  it('lets the folder named like the id win when two folders declare one id', async () => {
    const { app } = await createTestApp({
      files: {
        '.obsidian/plugins/aaa-copy/manifest.json': JSON.stringify({ id: 'twin', name: 'Copy' }),
        '.obsidian/plugins/twin/manifest.json': JSON.stringify({ id: 'twin', name: 'Original' }),
      },
    });
    expect(app.plugins.manifests.twin.name).toBe('Original');
  });

  it('reads the enabled list as a set in file order and treats anything else as empty', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app } = await createTestApp({ files: { ...pluginFiles('alpha', 'module.exports = class {};'), ...enabled('zeta', 'alpha', 'ghost') } });
    // Ids stay although `zeta` and `ghost` have no manifest and `alpha` fails to load: the set is intent.
    expect([...app.plugins.enabledPlugins]).toEqual(['zeta', 'alpha', 'ghost']);
    const second = await createTestApp({ files: { ...pluginFiles('alpha', 'module.exports = class {};'), '.obsidian/community-plugins.json': '{"alpha": true}' } });
    expect(second.app.plugins.enabledPlugins.size).toBe(0);
  });
});

describe('cold start (plugin-loader §4.1, §9 items 4-6; seams §2.3)', () => {
  it('holds the boot invariants during module evaluation, the constructor and onload', async () => {
    const source = `const obsidian = require('obsidian');
const atEvaluation = { app: window.app === app, files: app.vault.getFiles().length, ready: app.workspace.layoutReady };
class Probe extends obsidian.Plugin {
  constructor(app, manifest) {
    super(app, manifest);
    window.pluginLog.push({ at: 'constructor', loading: app.plugins.loadingPluginId, inTable: 'probe' in app.plugins.plugins, dir: manifest.dir, own: Object.keys(this).sort() });
  }
  async onload() {
    const ws = this.app.workspace;
    await null;
    window.pluginLog.push({
      at: 'onload', atEvaluation,
      self: this.app.plugins.plugins.probe === this,
      loading: this.app.plugins.loadingPluginId,
      loaded: this._loaded,
      ready: ws.layoutReady,
      files: this.app.vault.getFiles().length,
      splits: [ws.rootSplit, ws.leftSplit, ws.rightSplit, ws.floatingSplit, ws.activeLeaf],
      queue: Array.isArray(ws.onLayoutReadyCallbacks),
      ribbon: !!ws.leftRibbon,
      suggests: ws.editorSuggest.suggests.length,
      themeElInHead: this.app.customCss.styleEl.parentNode === document.head,
      ownStyle: [...document.head.querySelectorAll('style')].some((el) => el.textContent.includes('probe-style')),
      earlier: !!this.app.plugins.plugins.first && [...document.head.querySelectorAll('style')].some((el) => el.textContent.includes('first-style')),
      config: this.app.vault.getConfig('tabSize'),
    });
    ws.onLayoutReady(() => window.pluginLog.push({ at: 'layout-ready', ready: ws.layoutReady, files: this.app.vault.getFiles().length, root: !!ws.rootSplit }));
  }
}
module.exports = Probe;`;
    const { app, workspace } = await createTestApp({
      files: {
        ...pluginFiles('first', pluginSource(''), { 'styles.css': '.first-style {}' }),
        ...pluginFiles('probe', source, { 'styles.css': '.probe-style {}' }),
        ...enabled('first', 'probe'),
      },
      tree: [{ path: 'Note.md', type: 'file', ctime: 1, mtime: 1, size: 1 }],
    });
    await workspace.layoutReadyCallbacksDone;
    const [constructed, onload, ready] = log();
    expect(constructed).toEqual({
      at: 'constructor',
      loading: 'probe',
      inTable: false,
      dir: '.obsidian/plugins/probe',
      own: ['_children', '_events', '_lastDataModifiedTime', '_loaded', '_userDisabled', 'app', 'manifest', 'onConfigFileChange', 'settingTab'],
    });
    expect(onload).toEqual({
      at: 'onload',
      atEvaluation: { app: true, files: 0, ready: false },
      self: true,
      loading: 'probe',
      loaded: true,
      ready: false,
      files: 0,
      splits: [null, null, null, null, null],
      queue: true,
      ribbon: true,
      suggests: 4,
      themeElInHead: true,
      ownStyle: false,
      earlier: true,
      config: 4,
    });
    expect(ready).toEqual({ at: 'layout-ready', ready: true, files: 1, root: true });
    expect(app.plugins.loadingPluginId).toBeNull();
    expect(app.plugins.getPlugin('probe')).toBe(app.plugins.plugins.probe);
  });

  it('loads plugins strictly one at a time in list order', async () => {
    const slow = pluginSource(`log.push('a:start'); await new Promise((r) => setTimeout(r, 20)); log.push('a:end');`);
    const fast = pluginSource(`log.push('b:start');`);
    await createTestApp({ files: { ...pluginFiles('b', fast), ...pluginFiles('a', slow), ...enabled('a', 'b') } });
    expect(log()).toEqual(['a:start', 'a:end', 'b:start']);
  });

  it('inserts each stylesheet right before the theme element, in load order, with the original text', async () => {
    const css = '/* keep this comment */\n.from-plugin { color: red; }\n';
    const { app } = await createTestApp({
      files: {
        ...pluginFiles('one', pluginSource(''), { 'styles.css': css }),
        ...pluginFiles('two', pluginSource(''), { 'styles.css': '.two {}' }),
        ...pluginFiles('bare', pluginSource('')),
        ...enabled('one', 'bare', 'two'),
      },
    });
    const styles = [...document.head.querySelectorAll('style')];
    const themeIndex = styles.indexOf(app.customCss.styleEl);
    expect(styles[themeIndex - 2]?.textContent).toBe(css);
    expect(styles[themeIndex - 1]?.textContent).toBe('.two {}');
    expect(styles[themeIndex - 1]?.getAttribute('type')).toBe('text/css');
    // A plugin without styles.css gets no element at all.
    expect(styles.length).toBe(3);
  });

  it('does not call onUserEnable at start-up and rewrites the enabled list as a 2-space array', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const source = pluginSource('', `onUserEnable() { window.pluginLog.push('user-enable'); }`);
      const { adapter } = await createTestApp({ files: { ...pluginFiles('alpha', source), '.obsidian/community-plugins.json': '["alpha"]' } });
      expect(log()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1100);
      expect(adapter.files.get('.obsidian/community-plugins.json')?.data).toBe('[\n  "alpha"\n]');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('failures never stop the boot (plugin-loader §4.6)', () => {
  const cases: Array<[name: string, files: Record<string, string>, message: RegExp]> = [
    ['main.js missing', { '.obsidian/plugins/bad/manifest.json': JSON.stringify({ id: 'bad', name: 'Bad' }) }, /ENOENT/],
    ['syntax error', pluginFiles('bad', 'this is not javascript'), /Unexpected|identifier/i],
    ['module exports nothing', pluginFiles('bad', ''), /not a constructor/],
    ['export is not a Plugin subclass', pluginFiles('bad', 'module.exports = class { constructor() { window.pluginLog.push("constructed"); } };'), /Failed to load plugin bad/],
    ['constructor throws', pluginFiles('bad', `const o = require('obsidian'); module.exports = class extends o.Plugin { constructor(a, m) { super(a, m); throw new Error('ctor boom'); } };`), /ctor boom/],
    ['onload rejects', pluginFiles('bad', pluginSource(`this.addCommand({ id: 'x', name: 'X', callback() {} }); this.register(() => log.push('rolled back')); throw new Error('onload boom');`, `onunload() { window.pluginLog.push('onunload'); }`), { 'styles.css': '.bad-style {}' }), /onload boom/],
  ];

  for (const [name, files, message] of cases) {
    it(name, async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const good = pluginSource(`log.push('good loaded');`);
      const { app, workspace } = await createTestApp({ files: { ...files, ...pluginFiles('good', good), ...enabled('bad', 'good') } });
      // The boot went on: the next plugin loaded and the layout became ready.
      expect(log()).toContain('good loaded');
      expect(workspace.layoutReady).toBe(true);
      expect(app.plugins.plugins.bad).toBeUndefined();
      expect(app.plugins.plugins.good).toBeDefined();
      // Intent is kept, the failure is recorded for the settings screen and reported.
      expect(app.plugins.enabledPlugins.has('bad')).toBe(true);
      expect(app.plugins.loadErrors.bad).toMatch(message);
      expect(Notice.messages).toContain('Failed to load plugin “bad”');
      expect(error.mock.calls.some((call) => call[0] === 'Plugin failure: bad')).toBe(true);
      expect(app.plugins.loadingPluginId).toBeNull();
    });
  }

  it('rolls back what a plugin registered before its onload failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const [, files] = cases[5]!;
    const { app } = await createTestApp({ files: { ...files, ...enabled('bad') } });
    expect(log()).toEqual(['rolled back', 'onunload']);
    expect(app.commands.commands['bad:x']).toBeUndefined();
    expect(document.head.textContent).not.toContain('bad-style');
  });

  it('refuses a desktop-only plugin and says why', async () => {
    const { app } = await createTestApp({
      files: { ...pluginFiles('desk', pluginSource(`log.push('ran');`), {}, { isDesktopOnly: true, name: 'Desk' }), ...enabled('desk') },
    });
    expect(log()).toEqual([]);
    expect(app.plugins.plugins.desk).toBeUndefined();
    expect(app.plugins.loadErrors.desk).toContain('needs the desktop app');
    expect(await app.plugins.enablePluginAndSave('desk')).toBe(false);
    expect(Notice.messages.some((message) => message.includes('needs the desktop app'))).toBe(true);
  });

  it('refuses the versions the reference blocks', async () => {
    const { app } = await createTestApp({
      files: { ...pluginFiles('settings-search', pluginSource(`log.push('ran');`)), ...pluginFiles('cmdr', pluginSource(`log.push('cmdr');`), {}, { version: '0.5.4' }) },
    });
    expect(await app.plugins.enablePlugin('settings-search')).toBe(false);
    expect(app.plugins.isDeprecated('settings-search')).toBe(true);
    expect(await app.plugins.enablePlugin('cmdr')).toBe(true);
    expect(log()).toEqual(['cmdr']);
  });
});

describe('enable, disable, reload (plugin-loader §4.2, §4.8, §9 items 7, 11-13)', () => {
  const lifecycle = pluginSource(
    `log.push('onload');
     this.addChild(new (class extends obsidian.Component { onunload() { window.pluginLog.push('child 1'); } })());
     this.addChild(new (class extends obsidian.Component { onunload() { window.pluginLog.push('child 2'); } })());
     const styled = () => [...document.head.querySelectorAll('style')].some((el) => el.textContent.includes('life-style'));
     this.register(() => log.push('cleanup 1, styled: ' + styled()));
     this.register(() => log.push('cleanup 2, styled: ' + styled()));
     this.styled = styled;`,
    `onUserEnable() { window.pluginLog.push('user-enable, styled: ' + this.styled()); this.register(() => window.pluginLog.push('late cleanup, styled: ' + this.styled())); }
     onunload() { window.pluginLog.push('onunload'); }`,
  );

  it('runs onUserEnable after onload and the stylesheet, and unloads in the observed order', async () => {
    const { app } = await createTestApp({ files: pluginFiles('life', lifecycle, { 'styles.css': '.life-style {}' }) });
    expect(await app.plugins.enablePluginAndSave('life')).toBe(true);
    expect(log()).toEqual(['onload', 'user-enable, styled: true']);
    expect(app.plugins.enabledPlugins.has('life')).toBe(true);
    log().length = 0;
    await app.plugins.disablePluginAndSave('life');
    // Children last-added-first, then cleanups in reverse. The stylesheet removal sits where
    // `loadCSS` ran: above the registrations of `onload`, below the one made later.
    expect(log()).toEqual(['child 2', 'child 1', 'late cleanup, styled: true', 'cleanup 2, styled: false', 'cleanup 1, styled: false', 'onunload']);
    expect(app.plugins.plugins.life).toBeUndefined();
    expect(app.plugins.enabledPlugins.has('life')).toBe(false);
  });

  it('evaluates the module again on every enable and returns the running instance when already loaded', async () => {
    const { app } = await createTestApp({ files: pluginFiles('life', lifecycle) });
    await app.plugins.enablePlugin('life');
    const first = app.plugins.plugins.life;
    expect(await app.plugins.loadPlugin('life')).toBe(first);
    expect(await app.plugins.enablePlugin('life')).toBe(true);
    expect(app.plugins.plugins.life).toBe(first);
    await app.plugins.disablePlugin('life');
    await app.plugins.enablePlugin('life');
    expect(app.plugins.plugins.life).not.toBe(first);
    expect(app.plugins.plugins.life.constructor).not.toBe(first.constructor);
  });

  it('marks a user-initiated disable so registerView closes the leaves only then', async () => {
    const source = pluginSource(`this.registerView('life-view', () => ({}));`);
    const { app, workspace } = await createTestApp({ files: pluginFiles('life', source) });
    await app.plugins.enablePlugin('life');
    expect(app.viewRegistry.viewByType['life-view']).toBeDefined();
    await app.plugins.disablePlugin('life');
    expect(workspace.detachedTypes).toEqual([]);
    expect(app.viewRegistry.viewByType['life-view']).toBeUndefined();
    await app.plugins.enablePlugin('life');
    await app.plugins.disablePlugin('life', true);
    expect(workspace.detachedTypes).toEqual(['life-view']);
  });

  it('fires changed through didChange and answers null or false for unknown ids', async () => {
    const { app } = await createTestApp({ files: pluginFiles('life', lifecycle) });
    let changes = 0;
    app.plugins.on('changed', () => changes++);
    expect(await app.plugins.enablePlugin('nope')).toBe(false);
    expect(await app.plugins.loadPlugin('nope')).toBeNull();
    expect(app.plugins.getPlugin('nope')).toBeNull();
    await app.plugins.enablePlugin('life');
    await tick(5);
    expect(changes).toBe(1);
    await app.plugins.disablePlugin('life');
    await tick(5);
    expect(changes).toBe(2);
  });
});

describe('restricted mode (plugin-loader §2.4, §9 item 18)', () => {
  const files = { ...pluginFiles('alpha', pluginSource(`log.push('alpha');`), {}, {}), ...enabled('alpha'), '.obsidian/appearance.json': '{"cssTheme":"Moon"}', '.obsidian/themes/Moon/manifest.json': '{"name":"Moon"}', '.obsidian/themes/Moon/theme.css': '.moon {}' };

  it('loads nothing when the switch is off and resolves loadPlugin to undefined', async () => {
    const { app, adapter } = await createTestApp({ files, pluginsAllowed: false });
    expect(log()).toEqual([]);
    expect(app.plugins.isEnabled()).toBe(false);
    adapter.reads.length = 0;
    expect(await app.plugins.loadPlugin('alpha')).toBeUndefined();
    expect(adapter.reads).toEqual([]);
    // `enablePlugin` does not test the switch itself (observed quirk): it reports success.
    expect(await app.plugins.enablePlugin('alpha')).toBe(true);
    expect(app.plugins.plugins.alpha).toBeUndefined();
    expect(Modal.openModals).toEqual([]);
  });

  it('asks once when undecided, keeps custom CSS off until answered, and loads after consent', async () => {
    const { app } = await createTestApp({ files, pluginsAllowed: null });
    await app.customCss.loaded;
    await tick();
    expect(log()).toEqual([]);
    expect(Modal.openModals.length).toBe(1);
    const modal = Modal.openModals[0]!;
    expect(modal.modalEl.classList.contains('mod-trust-folder')).toBe(true);
    expect(app.customCss.disabled).toBe(true);
    expect(app.customCss.styleEl.textContent).toBe('');
    modal.modalEl.querySelector<HTMLElement>('button.mod-cta')!.click();
    await tick(10);
    expect(localStorage.getItem(`enable-plugin-${TEST_APP_ID}`)).toBe('true');
    expect(log()).toEqual(['alpha']);
    expect(app.customCss.disabled).toBe(false);
    expect(app.customCss.styleEl.textContent).toBe('.moon {}');
    expect(app.setting.isOpen).toBe(true);
  });

  it('switches every plugin off and on again through setEnable without touching the enabled list', async () => {
    const { app } = await createTestApp({ files });
    expect(log()).toEqual(['alpha']);
    await app.plugins.setEnable(false);
    expect(app.plugins.plugins.alpha).toBeUndefined();
    expect([...app.plugins.enabledPlugins]).toEqual(['alpha']);
    await app.plugins.setEnable(true);
    expect(log()).toEqual(['alpha', 'alpha']);
  });

  it('does not look at the switch when the vault has no plugin at all', async () => {
    await createTestApp({ files: {}, pluginsAllowed: null });
    expect(Modal.openModals).toEqual([]);
  });
});

describe('plugin data (plugin-loader §4.7, §9 items 9-10)', () => {
  const source = pluginSource(
    `window.dataPlugin = this;`,
    `async onExternalSettingsChange() { window.pluginLog.push('external: ' + JSON.stringify(await this.loadData())); }`,
  );

  it('answers null for a missing file without logging, undefined for an unparseable one', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { adapter } = await createTestApp({ files: { ...pluginFiles('data', source), ...enabled('data') } });
    const plugin = (window as any).dataPlugin;
    expect(await plugin.loadData()).toBeNull();
    expect(error).not.toHaveBeenCalled();
    adapter.seed('.obsidian/plugins/data/data.json', '');
    expect(await plugin.loadData()).toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    adapter.seed('.obsidian/plugins/data/data.json', '{"a":1}', 4242);
    expect(await plugin.loadData()).toEqual({ a: 1 });
    // The file's time is remembered when the plugin listens for external changes.
    expect(plugin._lastDataModifiedTime).toBe(4242);
  });

  it('writes two-space JSON at once, stamped with the remembered time', async () => {
    const { adapter } = await createTestApp({ files: { ...pluginFiles('data', source), ...enabled('data') } });
    const plugin = (window as any).dataPlugin;
    await plugin.saveData({ a: 1 });
    const file = adapter.files.get('.obsidian/plugins/data/data.json')!;
    expect(file.data).toBe('{\n  "a": 1\n}');
    expect(file.mtime).toBe(plugin._lastDataModifiedTime);
    await plugin.saveData(null);
    expect(adapter.files.get('.obsidian/plugins/data/data.json')!.data).toBe('null');
    await plugin.saveData(undefined);
    expect(adapter.files.get('.obsidian/plugins/data/data.json')!.data).toBe('');
  });

  it('reports a foreign change once and never the plugin’s own save', async () => {
    const { adapter } = await createTestApp({ files: { ...pluginFiles('data', source), ...enabled('data') } });
    const plugin = (window as any).dataPlugin;
    await plugin.saveData({ own: true });
    await tick(80);
    expect(log()).toEqual([]);
    adapter.externalWrite('.obsidian/plugins/data/data.json', '{"theirs":1}', Date.now() + 5000);
    await tick(80);
    expect(log()).toEqual(['external: {"theirs":1}']);
    // The same file time again is not a new change.
    adapter.onChange?.('.obsidian/plugins/data/data.json');
    await tick(80);
    expect(log().length).toBe(1);
  });

  it('ignores data files of plugins that are not enabled, and of other folders', async () => {
    const { app, adapter } = await createTestApp({ files: { ...pluginFiles('data', source) } });
    await app.plugins.enablePlugin('data');
    adapter.externalWrite('.obsidian/plugins/data/data.json', '{}', Date.now() + 5000);
    adapter.externalWrite('.obsidian/plugins/data/nested/data.json', '{}', Date.now() + 5000);
    await tick(80);
    expect(log()).toEqual([]);
  });
});
