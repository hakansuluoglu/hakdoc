// Boots a complete `App` on fakes for unit tests. The test file must mock the ui/ and markdown/
// skeletons first (see `mock-ui.ts` for the four lines to copy).
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { TreeEntry } from '../../../server/api';
import { setServerApi } from '../../../server/instance';
import { SettingModal } from '../../../settings/setting-modal';
import type * as I from '../../internal';
import { App } from '../app';
import { clearPluginModules } from '../module-registry';
import { setRegistryEndpoints } from '../registry';
import { createFakeParts, FakeServerApi, type FakeVault, type FakeWorkspace, type MemoryAdapter } from './fakes';

export const TEST_APP_ID = 'feedfacefeedface';

export interface TestAppOptions {
  /** Files in the vault before boot, by path (config files and plugin folders included). */
  files?: Record<string, string>;
  /** Restricted-mode switch of this "device": `true` (default) lets plugins run, `null` leaves it undecided. */
  pluginsAllowed?: boolean | null;
  tree?: TreeEntry[];
  builtins?: I.AppParts['builtins'];
  corePlugins?: I.InternalPluginDefinition[];
  /** Phases reported to `onProgress` are appended here. */
  progress?: string[];
  /** Skip `boot()`: the caller runs it. */
  construct?: boolean;
}

export interface TestApp {
  /** Untyped on purpose: tests poke at internals the seam types deliberately hide. */
  app: any;
  adapter: MemoryAdapter;
  vault: FakeVault;
  workspace: FakeWorkspace;
  api: FakeServerApi;
}

type Recorded = [target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions];
let recorded: Recorded[] = [];

/** Records the window- and document-level listeners an app installs, so the next test starts without them. */
function recordGlobalListeners(): () => void {
  const originals = [window, document].map((target) => [target, target.addEventListener] as const);
  for (const [target, original] of originals) {
    target.addEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      recorded.push([target, type, listener, options]);
      return original.call(this, type, listener, options);
    } as typeof target.addEventListener;
  }
  return () => {
    for (const [target, original] of originals) target.addEventListener = original as typeof target.addEventListener;
  };
}

/** Leaves the page as a fresh tab would find it. */
export function resetPage(): void {
  for (const [target, type, listener, options] of recorded) target.removeEventListener(type, listener, options);
  recorded = [];
  document.head.querySelectorAll('style').forEach((el) => el.remove());
  document.body.replaceChildren();
  document.body.className = '';
  document.body.removeAttribute('style');
  localStorage.clear();
  clearPluginModules();
  setRegistryEndpoints(null);
  delete (window as any).app;
}

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  resetPage();
  const api = new FakeServerApi();
  setServerApi(api as any);
  const allowed = options.pluginsAllowed === undefined ? true : options.pluginsAllowed;
  if (allowed !== null) localStorage.setItem(`enable-plugin-${TEST_APP_ID}`, String(allowed));
  const parts = createFakeParts({ SettingModal, builtins: options.builtins, corePlugins: options.corePlugins });
  const stopRecording = recordGlobalListeners();
  const boot = App.prototype.boot;
  const app = new App(
    {
      api: api as any,
      events: { on: () => () => {} } as any,
      appId: TEST_APP_ID,
      vaultName: 'Test vault',
      tree: Promise.resolve(options.tree ?? []),
      configFiles: Promise.resolve({}),
      containerEl: document.body,
      onProgress: (phase) => options.progress?.push(phase),
    },
    parts,
  ) as any;
  (window as any).app = app;
  const adapter = app.vault.adapter as unknown as MemoryAdapter;
  for (const [path, data] of Object.entries(options.files ?? {})) adapter.seed(path, data);
  // Whoever calls `boot()`, the listeners it installs are recorded too.
  app.boot = async function (this: App): Promise<void> {
    try {
      await boot.call(this);
    } finally {
      stopRecording();
    }
  };
  if (!options.construct) await app.boot();
  return { app, adapter, vault: app.vault as unknown as FakeVault, workspace: app.workspace as unknown as FakeWorkspace, api };
}

/** The files of one plugin folder under `.obsidian/plugins/<id>/`. */
export function pluginFiles(id: string, mainJs: string, extra: Record<string, string> = {}, manifest: Record<string, unknown> = {}): Record<string, string> {
  const dir = `.obsidian/plugins/${id}`;
  const files: Record<string, string> = {
    [`${dir}/manifest.json`]: JSON.stringify({ id, name: `Name of ${id}`, version: '1.0.0', minAppVersion: '1.0.0', author: 'Tester', description: 'A test plugin', ...manifest }),
    [`${dir}/main.js`]: mainJs,
  };
  for (const [name, data] of Object.entries(extra)) files[`${dir}/${name}`] = data;
  return files;
}

/** A CommonJS plugin whose `onload` body is `body`; `this` is the plugin and `log` a shared array on `window`. */
export function pluginSource(body: string, members: string = ''): string {
  return `const obsidian = require('obsidian');
class TestPlugin extends obsidian.Plugin {
  async onload() {
    const log = (window.pluginLog = window.pluginLog || []);
    ${body}
  }
  ${members}
}
module.exports = TestPlugin;
`;
}

/** Waits for timers and pending promise callbacks to run. */
export function tick(ms: number = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
