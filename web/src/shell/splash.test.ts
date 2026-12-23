import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSplash } from './splash';

class Offline extends Error {
  code = 'EOFFLINE';
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  document.body.empty();
  vi.useRealTimers();
});

describe('splash', () => {
  it('builds the status element start-up reports through, replacing one a failed start left behind', () => {
    const stale = document.body.createDiv({ cls: 'app-splash mod-error' });
    const splash = createSplash(document.body, 'Starting…');
    expect(stale.isConnected).toBe(false);
    const el = document.querySelector('.app-splash') as HTMLElement;
    expect(document.querySelectorAll('.app-splash')).toHaveLength(1);
    expect(el.getAttribute('role')).toBe('status');
    expect(el.querySelector('.app-splash-title')?.textContent).toBe('HakDoc');
    expect(el.querySelector('.app-splash-message')?.textContent).toBe('Starting…');
    splash.set('Reading the vault…');
    expect(el.querySelector('.app-splash-message')?.textContent).toBe('Reading the vault…');
  });

  it('shows a determinate bar for a long first indexing pass, also on the splash index.html painted', () => {
    // The painted splash, as index.html has it.
    const painted = document.body.createDiv({ attr: { id: 'hakdoc-splash' } });
    const track = painted.createDiv('hakdoc-splash-progress');
    const fill = track.createDiv('hakdoc-splash-progress-bar');
    const splash = createSplash(document.body);
    splash.progress(750, 3000);
    const bar = document.querySelector('.app-splash-progress') as HTMLElement;
    expect([bar.getAttribute('role'), bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['progressbar', '750', '3000']);
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('25.0%');
    expect(track.classList.contains('is-visible')).toBe(true);
    expect(fill.style.width).toBe('25%');
    splash.progress(0, 0);
    expect(document.querySelector('.app-splash-progress')).toBeNull();
    expect(track.classList.contains('is-visible')).toBe(false);
  });

  it('leaves at once when the app is there (the painted splash does the fade)', () => {
    const splash = createSplash(document.body);
    splash.done();
    expect(document.querySelector('.app-splash')).toBeNull();
    expect(document.body.childElementCount).toBe(0);
  });

  it('gives an unreachable server a calm screen: what to check, a button, the cause folded away', () => {
    const splash = createSplash(document.body);
    splash.fail(new Offline('server unreachable: Failed to fetch'), { probe: async () => false, reload: () => {} });
    const screen = document.querySelector('.app-splash.mod-error.mod-offline') as HTMLElement;
    expect(screen.getAttribute('role')).toBe('alert');
    expect(screen.querySelector('h1')?.textContent).toBe('The HakDoc server cannot be reached');
    expect(screen.querySelector('.app-splash-status')?.textContent).toBe('HakDoc opens by itself as soon as the server answers.');
    expect(screen.querySelector('details')?.hasAttribute('open')).toBe(false);
    expect(screen.querySelector('details pre')?.textContent).toBe('server unreachable: Failed to fetch');
    expect(document.activeElement).toBe(screen.querySelector('button'));
  });

  it('keeps asking in the background and reloads by itself when the server answers', async () => {
    let answers = false;
    const probe = vi.fn(async () => answers);
    const reload = vi.fn();
    createSplash(document.body).fail(new Offline('server unreachable'), { probe, reload });
    await vi.advanceTimersByTimeAsync(2000);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    answers = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(reload).toHaveBeenCalledTimes(1);
    // Nothing keeps running afterwards.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('looks again at once when the app comes back to the front', async () => {
    const probe = vi.fn(async () => false);
    createSplash(document.body).fail(new Offline('server unreachable'), { probe, reload: () => {} });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('shows the cause in full when the app itself failed, and does not poll', async () => {
    const probe = vi.fn(async () => true);
    const reload = vi.fn();
    const splash = createSplash(document.body);
    splash.fail(new Error('workspace exploded'), { probe, reload });
    const screen = document.querySelector('.app-splash.mod-error') as HTMLElement;
    expect(screen.classList.contains('mod-offline')).toBe(false);
    expect(screen.querySelector('h1')?.textContent).toBe('HakDoc could not start');
    expect(screen.querySelector(':scope > pre')?.textContent).toContain('workspace exploded');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probe).not.toHaveBeenCalled();
    (screen.querySelector('button') as HTMLButtonElement).click();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
