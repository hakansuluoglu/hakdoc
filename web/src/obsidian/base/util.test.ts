import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  arrayBufferToBase64, arrayBufferToHex, base64ToArrayBuffer, debounce, getBlobArrayBuffer,
  hexToArrayBuffer, normalizePath,
} from './util';

describe('normalizePath', () => {
  // Vectors from vault-format §2.4 and the typings' JSDoc.
  it.each([
    ['', '/'],
    ['/', '/'],
    ['//', '/'],
    ['a//b/', 'a/b'],
    ['/a/b', 'a/b'],
    ['a\\b\\c', 'a/b/c'],
    ['  a/b  ', '  a/b  '],
    ['a/./b', 'a/./b'],
    ['a/../b', 'a/../b'],
    ['./a', './a'],
    ['foo/bar', 'foo/bar'],
    ['/foo/bar', 'foo/bar'],
    ['foo/bar/', 'foo/bar'],
    ['foo//bar', 'foo/bar'],
    ['foo\\bar', 'foo/bar'],
    ['foo\\/\\bar', 'foo/bar'],
    ['foo bar', 'foo bar'],
    ['foo bar', 'foo bar'],
    ['Home.md', 'Home.md'],
  ])('%j -> %j', (input, expected) => {
    expect(normalizePath(input)).toBe(expected);
  });

  it('replaces both kinds of non-breaking space (written as escapes so the test cannot hide them)', () => {
    expect(normalizePath('foo\u00A0bar')).toBe('foo\u0020bar');
    expect(normalizePath('foo\u202Fbar')).toBe('foo\u0020bar');
    expect(normalizePath('a\u00A0\u202F/b')).toBe('a\u0020\u0020/b');
    // Other Unicode spaces are left alone.
    expect(normalizePath('a\u2009b')).toBe('a\u2009b');
  });

  it('applies Unicode NFC', () => {
    const nfd = 'über/café.md';
    expect(normalizePath(nfd)).toBe('über/café.md');
  });
});

describe('debounce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls once after the timeout with the latest arguments and context', () => {
    const calls: unknown[] = [];
    const debounced = debounce(function (this: unknown, text: string) {
      calls.push([this, text]);
    }, 100);
    const ctx = { debounced };
    ctx.debounced('first');
    vi.advanceTimersByTime(60);
    ctx.debounced('second');
    vi.advanceTimersByTime(39);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([[ctx, 'second']]);
  });

  it('without resetTimer the deadline stays at the first call', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 100, false);
    debounced();
    vi.advanceTimersByTime(90);
    debounced();
    vi.advanceTimersByTime(10);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('with resetTimer every call pushes the deadline back', () => {
    // The typings' own example: the first text is never printed.
    const fn = vi.fn();
    const debounced = debounce(fn, 1000, true);
    debounced('Hello world');
    vi.advanceTimersByTime(500);
    debounced('World, hello');
    vi.advanceTimersByTime(999);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn.mock.calls).toEqual([['World, hello']]);
  });

  it('starts a fresh cycle after firing', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 10);
    debounced(1);
    vi.advanceTimersByTime(10);
    debounced(2);
    vi.advanceTimersByTime(10);
    expect(fn.mock.calls).toEqual([[1], [2]]);
  });

  it('defaults to a zero timeout that still defers the call', () => {
    const fn = vi.fn();
    debounce(fn)();
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('returns itself from a call and from cancel()', () => {
    const debounced = debounce(() => {}, 10);
    expect(debounced()).toBe(debounced);
    expect(debounced.cancel()).toBe(debounced);
  });

  it('cancel() drops the pending call', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 10);
    debounced();
    debounced.cancel();
    vi.advanceTimersByTime(50);
    expect(fn).not.toHaveBeenCalled();
    expect(debounced.run()).toBeUndefined();
  });

  it('run() fires a pending call now and returns its value, otherwise does nothing', () => {
    const fn = vi.fn((n: number) => n * 2);
    const debounced = debounce(fn, 10);
    expect(debounced.run()).toBeUndefined();
    expect(fn).not.toHaveBeenCalled();
    debounced(21);
    expect(debounced.run()).toBe(42);
    vi.advanceTimersByTime(50);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('binary conversions', () => {
  const bytes = (...values: number[]): ArrayBuffer => new Uint8Array(values).buffer;

  it('arrayBufferToBase64 / base64ToArrayBuffer', () => {
    expect(arrayBufferToBase64(bytes())).toBe('');
    expect(arrayBufferToBase64(bytes(72, 105))).toBe('SGk=');
    expect(arrayBufferToBase64(bytes(0, 255, 254, 128))).toBe('AP/+gA==');
    expect(new Uint8Array(base64ToArrayBuffer('AP/+gA=='))).toEqual(new Uint8Array([0, 255, 254, 128]));
    expect(base64ToArrayBuffer('').byteLength).toBe(0);
  });

  it('round-trips a buffer larger than one conversion chunk', () => {
    const big = new Uint8Array(100_000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) % 256;
    const back = new Uint8Array(base64ToArrayBuffer(arrayBufferToBase64(big.buffer)));
    expect(back.length).toBe(big.length);
    expect(back.every((value, i) => value === big[i])).toBe(true);
  });

  it('arrayBufferToHex / hexToArrayBuffer', () => {
    expect(arrayBufferToHex(bytes())).toBe('');
    expect(arrayBufferToHex(bytes(0, 15, 16, 171, 255))).toBe('000f10abff');
    expect(new Uint8Array(hexToArrayBuffer('000f10ABff'))).toEqual(new Uint8Array([0, 15, 16, 171, 255]));
    expect(hexToArrayBuffer('').byteLength).toBe(0);
  });

  it('getBlobArrayBuffer', async () => {
    const buffer = await getBlobArrayBuffer(new Blob([new Uint8Array([1, 2, 3])]));
    expect(new Uint8Array(buffer)).toEqual(new Uint8Array([1, 2, 3]));
  });
});
