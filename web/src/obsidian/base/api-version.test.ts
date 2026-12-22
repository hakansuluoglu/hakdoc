import { describe, expect, it } from 'vitest';
import { apiVersion, requireApiVersion } from './api-version';

describe('apiVersion', () => {
  it('declares the observed release', () => {
    expect(apiVersion).toBe('1.15.1');
  });

  it.each([
    ['1.15.1', true],
    ['1.15.2', false],
    ['1.15.0', true],
    ['1.16.0', false],
    ['2.0.0', false],
    ['1.0.0', true],
    ['0.13.21', true],
    ['1.13.1', true],
    ['1.9.14', true],
    ['1.15', true],
    ['1.16', false],
    ['1', true],
    ['2', false],
    ['1.15.1.1', false],
    ['not a version', true],
    ['', true],
  ])('requireApiVersion(%j) is %j', (version, expected) => {
    expect(requireApiVersion(version)).toBe(expected);
  });

  it('treats a non-string argument as unparseable', () => {
    expect(requireApiVersion(undefined as never)).toBe(true);
  });
});
