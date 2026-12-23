import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashText, sha256Hex } from './sha256';

const reference = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe('sha256', () => {
  it('matches the published vectors', () => {
    expect(hashText('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hashText('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    // The single byte `x`: the value the reference stored for such a file (vault-format.md §4).
    expect(hashText('x')).toBe('2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881');
  });

  it('agrees with a reference implementation around every padding boundary', () => {
    for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 70_001]) {
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = (i * 31 + length) & 0xff;
      expect(sha256Hex(bytes), `length ${length}`).toBe(reference(bytes));
    }
  });

  it('hashes the UTF-8 bytes of a text', () => {
    const text = 'Türkçe ✓ 😀 ́';
    expect(hashText(text)).toBe(reference(new TextEncoder().encode(text)));
  });
});
