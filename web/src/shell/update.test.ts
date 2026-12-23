import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootLayout, createFakeApp, NoteView, registerNoteView, type FakeApp } from '../obsidian/workspace/testing';

const worker = vi.hoisted(() => ({ applied: 0 }));
vi.mock('./service-worker', () => ({
  applyUpdate: async () => {
    worker.applied += 1;
  },
  checkForUpdate: async () => false,
  onUpdateState: () => () => undefined,
  updateState: () => 'ready',
}));

const { installUpdatePrompt, reloadForUpdate, saveOpenEditors } = await import('./update');

let fake: FakeApp;
let view: NoteView;
let online: boolean;

function notices(): string[] {
  return Array.from(document.querySelectorAll('.notice'), (el) => el.textContent ?? '');
}

function type(text: string): void {
  view.inputEl.value = text;
  view.inputEl.dispatchEvent(new Event('input'));
}

beforeEach(async () => {
  worker.applied = 0;
  online = true;
  fake = createFakeApp({ files: { 'Board.md': 'start', 'Other.md': 'other' } });
  registerNoteView(fake.app);
  await bootLayout(fake);
  (fake.app.vault.adapter as unknown as { probe: () => Promise<boolean> }).probe = async () => online;
  const leaf = fake.workspace.getLeaf(false);
  await leaf.openFile(fake.file('Board.md'));
  view = leaf.view as unknown as NoteView;
  expect(view).toBeInstanceOf(NoteView);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.empty();
});

describe('saving before an update reload', () => {
  it('saves a text view without a `dirty` flag whose edit still waits for its delayed save', async () => {
    // A plugin's text view (Kanban) only calls `requestSave`, which writes two seconds later.
    type('moved a card');
    expect(await saveOpenEditors(fake.app)).toEqual([]);
    expect(fake.disk.get('Board.md')).toBe('moved a card');
  });

  it('does not reload when the server refuses a save, and says which note', async () => {
    const refused = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    vi.spyOn(fake.app.vault, 'modify').mockRejectedValue(refused);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    type('typed a moment ago');
    expect(await reloadForUpdate(fake.app)).toBe(false);
    expect(worker.applied).toBe(0);
    expect(notices().join('\n')).toContain('"Board"');
    expect(view.getViewData()).toBe('typed a moment ago');
  });

  it('tries a save that already failed again instead of taking it for done', async () => {
    const refused = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const modify = vi.spyOn(fake.app.vault, 'modify').mockRejectedValue(refused);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    type('typed before Reload');
    // The editor's own delayed save fails first.
    await expect(view.save()).rejects.toBe(refused);
    expect(await reloadForUpdate(fake.app)).toBe(false);
    expect(worker.applied).toBe(0);

    // Once the server takes it, the text is written and the reload goes ahead.
    modify.mockRestore();
    expect(await reloadForUpdate(fake.app)).toBe(true);
    expect(fake.disk.get('Board.md')).toBe('typed before Reload');
    expect(worker.applied).toBe(1);
  });

  it('waits for a save that is already under way', async () => {
    let finish!: () => void;
    const write = fake.app.vault.modify.bind(fake.app.vault);
    vi.spyOn(fake.app.vault, 'modify').mockImplementationOnce(async (file, data) => {
      await new Promise<void>((resolve) => (finish = resolve));
      await write(file, data);
    });
    type('still on its way');
    const delayed = view.save();
    const reload = reloadForUpdate(fake.app);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(worker.applied).toBe(0);
    finish();
    await delayed;
    expect(await reload).toBe(true);
    expect(fake.disk.get('Board.md')).toBe('still on its way');
    expect(worker.applied).toBe(1);
  });

  it('does not make a switch to another note wait for that save', async () => {
    let finish!: () => void;
    const write = fake.app.vault.modify.bind(fake.app.vault);
    vi.spyOn(fake.app.vault, 'modify').mockImplementationOnce(async (file, data) => {
      await new Promise<void>((resolve) => (finish = resolve));
      await write(file, data);
    });
    type('still on its way');
    const delayed = view.save();
    // Only a reload has to wait; on a stalled connection the tab would hang for the whole time limit.
    const opened = fake.workspace.getLeaf(false).openFile(fake.file('Other.md'));
    const first = await Promise.race([opened.then(() => 'opened'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 200))]);
    expect(first).toBe('opened');
    expect(view.file?.path).toBe('Other.md');
    finish();
    await delayed;
    expect(fake.disk.get('Board.md')).toBe('still on its way');
  });

  it('waits for the write of a note the tab has left, and names that note when it fails', async () => {
    let refuse!: (error: unknown) => void;
    vi.spyOn(fake.app.vault, 'modify').mockImplementationOnce(() => new Promise<void>((_resolve, reject) => (refuse = reject)));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    type('typed in Board');
    const delayed = view.save().catch(() => undefined);
    await fake.workspace.getLeaf(false).openFile(fake.file('Other.md'));
    // The tab's own save of Other completes meanwhile: Board's write is still the one to wait for.
    type('edited other');
    await view.save();
    const reload = reloadForUpdate(fake.app);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(worker.applied).toBe(0);
    refuse(Object.assign(new Error('refused'), { code: 'EACCES' }));
    await delayed;
    expect(await reload).toBe(false);
    expect(worker.applied).toBe(0);
    expect(notices().join(' ')).toContain('"Board"');
    expect(notices().join(' ')).not.toContain('"Other"');
  });

  it('keeps a failed write of the note before from changing what the next note counts as saved', async () => {
    // Both notes hold the same text when the write fails: the baseline that falls back is Board's alone.
    await fake.app.vault.modify(fake.file('Other.md'), 'same');
    let refuse!: (error: unknown) => void;
    vi.spyOn(fake.app.vault, 'modify').mockImplementationOnce(() => new Promise<void>((_resolve, reject) => (refuse = reject)));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    type('same');
    const delayed = view.save().catch(() => undefined);
    await fake.workspace.getLeaf(false).openFile(fake.file('Other.md'));
    refuse(Object.assign(new Error('refused'), { code: 'EACCES' }));
    await delayed;
    // Another device changes Other: the view, which has nothing unsaved, shows it and never writes over it.
    await fake.app.vault.modify(fake.file('Other.md'), 'theirs');
    await expect.poll(() => view.inputEl.value).toBe('theirs');
    await view.save();
    expect(fake.disk.get('Other.md')).toBe('theirs');
  });

  it('goes back to what the file really holds when two writes in a row fail', async () => {
    const refusals: Array<(error: unknown) => void> = [];
    const stall = (): Promise<void> => new Promise<void>((_resolve, reject) => refusals.push(reject));
    vi.spyOn(fake.app.vault, 'modify').mockImplementationOnce(stall).mockImplementationOnce(stall);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    type('a');
    const first = view.save().catch(() => undefined);
    type('ab');
    const second = view.save().catch(() => undefined);
    for (const refuse of refusals) refuse(Object.assign(new Error('refused'), { code: 'EACCES' }));
    await Promise.all([first, second]);
    // Back to 'a', which never reached the file: it is still text to write.
    type('a');
    expect(await reloadForUpdate(fake.app)).toBe(true);
    expect(fake.disk.get('Board.md')).toBe('a');
  });

  it('does not reload when a write of one tab fails while the save of another is still on its way', async () => {
    const second = fake.workspace.getLeaf('tab');
    await second.openFile(fake.file('Other.md'));
    const other = second.view as unknown as NoteView;
    let refuse!: (error: unknown) => void;
    let finish!: () => void;
    const write = fake.app.vault.modify.bind(fake.app.vault);
    vi.spyOn(fake.app.vault, 'modify')
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => (refuse = reject)))
      .mockImplementationOnce(async (file, data) => {
        await new Promise<void>((resolve) => (finish = resolve));
        await write(file, data);
      });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Board's delayed save has begun; Other still holds text nobody has written.
    type('typed in Board');
    const delayed = view.save().catch(() => undefined);
    other.inputEl.value = 'typed in Other';
    other.inputEl.dispatchEvent(new Event('input'));
    const reload = reloadForUpdate(fake.app);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Board's write is refused while the reload waits for Other's, then Other's lands.
    refuse(Object.assign(new Error('refused'), { code: 'EACCES' }));
    await delayed;
    finish();
    expect(await reload).toBe(false);
    expect(worker.applied).toBe(0);
    expect(notices().join(' ')).toContain('"Board"');
    expect(fake.disk.get('Other.md')).toBe('typed in Other');
  });

  it('names a note whose write failed by the name it has now', async () => {
    let refuse!: (error: unknown) => void;
    vi.spyOn(fake.app.vault, 'modify').mockImplementationOnce(() => new Promise<void>((_resolve, reject) => (refuse = reject)));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    type('typed in Board');
    const delayed = view.save().catch(() => undefined);
    await fake.app.vault.rename(fake.file('Board.md'), 'Renamed.md');
    const reload = reloadForUpdate(fake.app);
    // Refused once the reload is waiting for it: a failure before that is simply written again.
    await new Promise((resolve) => setTimeout(resolve, 20));
    refuse(Object.assign(new Error('refused'), { code: 'EACCES' }));
    await delayed;
    expect(await reload).toBe(false);
    expect(notices().join(' ')).toContain('"Renamed"');
  });

  it('takes a view whose save throws for one that could not be saved, and one whose save returns nothing for saved', async () => {
    (view as unknown as { save: () => unknown }).save = () => {
      throw new Error('a plugin view that cannot save');
    };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await reloadForUpdate(fake.app)).toBe(false);
    expect(worker.applied).toBe(0);
    expect(notices().join(' ')).toContain('Board');

    (view as unknown as { save: () => unknown }).save = () => undefined;
    expect(await reloadForUpdate(fake.app)).toBe(true);
    expect(worker.applied).toBe(1);
  });

  it('never rejects: a failure on the way is a reload that did not happen', async () => {
    (fake.app.vault.adapter as unknown as { probe: () => Promise<boolean> }).probe = async () => true;
    vi.spyOn(fake.app.workspace, 'iterateAllLeaves').mockImplementation(() => {
      throw new Error('broken');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await reloadForUpdate(fake.app)).toBe(false);
    expect(worker.applied).toBe(0);
    expect(notices().join(' ')).toContain('could not reload');
  });

  it('does not write again after a conflict: the vault has already shown the server version', async () => {
    const conflict = Object.assign(new Error('File changed on the server since it was read: Board.md'), { code: 'ECONFLICT' });
    const modify = vi.spyOn(fake.app.vault, 'modify').mockRejectedValueOnce(conflict);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    type('mine');
    expect(await reloadForUpdate(fake.app)).toBe(false);
    expect(await reloadForUpdate(fake.app)).toBe(true);
    expect(modify).toHaveBeenCalledTimes(1);
  });

  it('does not reload while the server cannot be reached: the app could not start again without it', async () => {
    online = false;
    type('written offline');
    expect(await reloadForUpdate(fake.app)).toBe(false);
    expect(worker.applied).toBe(0);
    expect(notices().join('\n')).toContain('server cannot be reached');

    online = true;
    expect(await reloadForUpdate(fake.app)).toBe(true);
    expect(worker.applied).toBe(1);
  });

  it('reloads when everything is saved', async () => {
    type('all fine');
    expect(await reloadForUpdate(fake.app)).toBe(true);
    expect(fake.disk.get('Board.md')).toBe('all fine');
    expect(worker.applied).toBe(1);
  });
});

describe('the update notice', () => {
  it('comes back when the reload did not happen', async () => {
    const refused = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    vi.spyOn(fake.app.vault, 'modify').mockRejectedValue(refused);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stop = installUpdatePrompt(fake.app);
    await fake.workspace.layoutReadyCallbacksDone;
    const first = document.querySelector<HTMLElement>('.notice.mod-update');
    expect(first).not.toBeNull();
    type('not saved yet');
    first!.querySelector<HTMLElement>('.notice-cta')!.click();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('.notice.mod-update')).filter((el) => el !== first)).toHaveLength(1));
    expect(worker.applied).toBe(0);
    stop();
  });
});
