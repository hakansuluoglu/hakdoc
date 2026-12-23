import { describe, expect, it, vi } from 'vitest';

vi.mock('../ui/modal', () => import('./testing/fake-ui'));
vi.mock('../ui/setting', () => import('./testing/fake-ui'));
vi.mock('../ui/notice', () => import('./testing/fake-ui'));
vi.mock('../markdown/renderer', () => import('./testing/fake-ui'));

import type { InternalPluginDefinition } from '../internal';
import { Plugin } from './plugin';
import { createTestApp, tick } from './testing/harness';

/* eslint-disable @typescript-eslint/no-explicit-any */

const DAILY_NOTES: InternalPluginDefinition = {
  id: 'daily-notes' as any,
  name: 'Core daily-notes',
  description: 'About daily-notes',
  defaultOn: true,
  create: (app, manifest) => new (class extends Plugin {})(app, manifest),
};

async function dailyNotes() {
  const { app, adapter } = await createTestApp({ corePlugins: [DAILY_NOTES] });
  const instance = app.internalPlugins.plugins['daily-notes'].instance;
  let external = 0;
  instance.onExternalSettingsChange = () => (external += 1);
  return { adapter, instance, external: () => external };
}

const FILE = '.obsidian/daily-notes.json';

// Another device stamps the file with its own clock, which need not agree with this one.
describe('core plugin data written by another client', () => {
  it('is adopted even when its time stamp is behind the last save of this tab', async () => {
    const { adapter, instance, external } = await dailyNotes();
    instance.options.folder = 'Mine';
    await instance.saveData(instance.options);
    await tick(700);
    const ownStamp = (await adapter.stat(FILE))!.mtime;
    adapter.externalWrite(FILE, JSON.stringify({ folder: 'Theirs' }), ownStamp - 30_000);
    await tick(700);
    expect(instance.options).toEqual({ folder: 'Theirs' });
    expect(external()).toBe(1);
  });

  it('is told from the late echo of an earlier own save while the options moved on', async () => {
    const { adapter, instance, external } = await dailyNotes();
    instance.options.folder = 'Dai';
    await instance.saveData(instance.options);
    const firstStamp = (await adapter.stat(FILE))!.mtime;
    const firstText = (await adapter.read(FILE)) as string;
    await new Promise((resolve) => setTimeout(resolve, 2));
    instance.options.folder = 'Daily';
    await instance.saveData(instance.options);
    await tick(700);
    // The first save, replayed late (an offline queue, a slow link), arrives after the second one.
    adapter.externalWrite(FILE, firstText, firstStamp);
    await tick(700);
    expect(instance.options).toEqual({ folder: 'Daily' });
    expect(external()).toBe(0);
  });
});
