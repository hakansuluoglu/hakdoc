import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./obsidian/ui/modal', () => import('./obsidian/plugin/testing/fake-ui'));
vi.mock('./obsidian/ui/setting', () => import('./obsidian/plugin/testing/fake-ui'));
vi.mock('./obsidian/ui/notice', () => import('./obsidian/plugin/testing/fake-ui'));
vi.mock('./obsidian/markdown/renderer', () => import('./obsidian/plugin/testing/fake-ui'));

import { boot } from './boot';
import { createFakeParts, FakeServerApi } from './obsidian/plugin/testing/fakes';
import { Notice } from './obsidian/plugin/testing/fake-ui';
import { resetPage } from './obsidian/plugin/testing/harness';
import { ApiError } from './server/api';
import { setServerApi } from './server/instance';
import { SettingModal } from './settings/setting-modal';

/* eslint-disable @typescript-eslint/no-explicit-any */
class BootApi extends FakeServerApi {
  calls: string[] = [];
  healthError: Error | null = null;
  async health(): Promise<any> {
    this.calls.push('health');
    if (this.healthError) throw this.healthError;
    return super.health();
  }
  async tree(): Promise<any[]> {
    this.calls.push('tree');
    return [{ path: 'Note.md', type: 'file', ctime: 1, mtime: 1, size: 1 }];
  }
  async readMany(paths: string[]): Promise<Record<string, null>> {
    this.calls.push(`readMany:${paths.join(',')}`);
    return {};
  }
}

const sockets: string[] = [];

beforeEach(() => {
  resetPage();
  sockets.length = 0;
  // The change feed opens a WebSocket; nothing answers in a unit test.
  vi.stubGlobal(
    'WebSocket',
    class {
      readyState = 0;
      constructor(url: string) {
        sockets.push(url);
      }
      close(): void {}
    },
  );
});

afterEach(() => {
  setServerApi(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const parts = (): ReturnType<typeof createFakeParts> => createFakeParts({ SettingModal });

describe('boot (architecture "Start-up sequence", seams §2.1 phases 1-2)', () => {
  it('connects, publishes window.app, runs the phases and takes the splash away', async () => {
    const api = new BootApi();
    setServerApi(api as any);
    const booting = boot(parts());
    const splash = document.querySelector('.app-splash') as HTMLElement;
    expect(splash.getAttribute('role')).toBe('status');
    const app: any = await booting;
    expect((window as any).app).toBe(app);
    expect((window as any).Notice).toBe(Notice);
    expect(typeof (window as any).createEl).toBe('function');
    // The change feed is opened before the tree is requested, and the config files are prefetched in one call.
    expect(sockets).toEqual(['ws://test/api/events']);
    expect(api.calls).toEqual([
      'health',
      'tree',
      'readMany:.obsidian/app.json,.obsidian/appearance.json,.obsidian/core-plugins.json,.obsidian/community-plugins.json,.obsidian/hotkeys.json,.obsidian/types.json,.obsidian/workspace-mobile.json,.obsidian/workspace.json',
    ]);
    expect(app.appId).toBe('feedfacefeedface');
    expect(app.vault.getName()).toBe('Test vault');
    expect(app.workspace.layoutReady).toBe(true);
    expect(app.vault.getFiles()).toHaveLength(1);
    expect(document.querySelector('.app-splash')).toBeNull();
    expect(document.querySelector('body > .app-container')).not.toBeNull();
  });

  it('shows a readable screen with a way to retry when the server cannot be reached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = new BootApi();
    api.healthError = new ApiError('EOFFLINE', 'server unreachable: Failed to fetch', 0);
    setServerApi(api as any);
    await expect(boot(parts())).rejects.toThrow('server unreachable');
    const screen = document.querySelector('.app-splash.mod-error') as HTMLElement;
    expect(screen.getAttribute('role')).toBe('alert');
    expect(screen.querySelector('h1')?.textContent).toBe('The HakDoc server cannot be reached');
    expect(screen.textContent).toContain('Check that the server is running');
    expect(screen.querySelector('pre')?.textContent).toContain('server unreachable: Failed to fetch');
    expect(screen.querySelector('button')?.textContent).toBe('Try again');
    expect(document.activeElement).toBe(screen.querySelector('button'));
    expect(document.querySelector('.app-container')).toBeNull();
  });

  it('shows the cause when a phase throws, and leaves no unhandled rejection behind', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setServerApi(new BootApi() as any);
    const broken = parts();
    (broken.constructors as any).Workspace = class {
      constructor() {
        throw new Error('workspace exploded');
      }
    };
    await expect(boot(broken)).rejects.toThrow('workspace exploded');
    const screen = document.querySelector('.app-splash.mod-error') as HTMLElement;
    expect(screen.querySelector('h1')?.textContent).toBe('HakDoc could not start');
    expect(screen.querySelector('pre')?.textContent).toContain('workspace exploded');
  });
});
