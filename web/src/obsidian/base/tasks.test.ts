import { describe, expect, it, vi } from 'vitest';
import { Tasks } from './tasks';

describe('Tasks', () => {
  it('is empty until something is added and resolves at once when empty', async () => {
    const tasks = new Tasks();
    expect(tasks.isEmpty()).toBe(true);
    await expect(tasks.promise()).resolves.toEqual([]);
  });

  it('add calls the callback immediately and waits for its promise', async () => {
    const tasks = new Tasks();
    let finish!: () => void;
    const start = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    tasks.add(start);
    expect(start).toHaveBeenCalledTimes(1);
    expect(tasks.isEmpty()).toBe(false);
    let done = false;
    const all = tasks.promise().then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    finish();
    await all;
    expect(done).toBe(true);
  });

  it('addPromise collects promises and promise() waits for all of them', async () => {
    const tasks = new Tasks();
    tasks.addPromise(Promise.resolve(1));
    tasks.addPromise(new Promise((resolve) => setTimeout(() => resolve(2), 5)));
    await expect(tasks.promise()).resolves.toEqual([1, 2]);
  });
});
