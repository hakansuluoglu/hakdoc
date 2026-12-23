import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, hasChosenScale, hexToRgb, normalizeLocal, normalizeOptions, rgbToHex } from './options';

describe('graph options (vault-format §1.7 graph.json)', () => {
  it('fills in the defaults of a missing file with the reference key names', () => {
    expect(normalizeOptions(null)).toEqual(DEFAULT_OPTIONS);
    expect(Object.keys(normalizeOptions({}))).toEqual([
      'collapse-filter', 'search', 'showTags', 'showAttachments', 'hideUnresolved', 'showOrphans', 'collapse-color-groups', 'colorGroups',
      'collapse-display', 'showArrow', 'textFadeMultiplier', 'nodeSizeMultiplier', 'lineSizeMultiplier', 'collapse-forces', 'centerStrength',
      'repelStrength', 'linkStrength', 'linkDistance', 'scale', 'close',
    ]);
  });

  it('keeps what a file written by the reference app holds', () => {
    const file = {
      'collapse-filter': false,
      search: 'path:Projects',
      showTags: true,
      colorGroups: [{ query: 'tag:#project', color: { a: 1, rgb: 14701138 } }],
      textFadeMultiplier: -1.3,
      linkDistance: 120,
      scale: 0.42,
      close: true,
    };
    const options = normalizeOptions(file);
    expect(options).toMatchObject(file);
    expect(options.showOrphans).toBe(true);
  });

  it('takes only a zoom level that differs from the default as somebody\'s choice', () => {
    // The options are written whole: a file saved because a filter changed still says "scale": 1.
    expect(hasChosenScale({ ...DEFAULT_OPTIONS })).toBe(false);
    expect(hasChosenScale({})).toBe(false);
    expect(hasChosenScale(null)).toBe(false);
    expect(hasChosenScale({ scale: 'big' })).toBe(false);
    expect(hasChosenScale({ scale: 0.42 })).toBe(true);
  });

  it('clamps values that are out of range and drops broken groups', () => {
    const options = normalizeOptions({ repelStrength: 99, nodeSizeMultiplier: -4, linkDistance: 'far', colorGroups: [null, { query: 3 }, { query: 'ok' }] });
    expect(options.repelStrength).toBe(20);
    expect(options.nodeSizeMultiplier).toBe(0.1);
    expect(options.linkDistance).toBe(250);
    expect(options.colorGroups).toEqual([{ query: 'ok', color: { a: 1, rgb: 0x808080 } }]);
    expect(normalizeLocal({ localJumps: 9, localBacklinks: false })).toEqual({ localJumps: 5, localBacklinks: false, localForelinks: true, localInterlinks: false });
  });

  it('converts group colours to and from the colour field', () => {
    expect(rgbToHex(14701138)).toBe('#e05252');
    expect(hexToRgb('#e05252')).toBe(14701138);
    expect(rgbToHex(255)).toBe('#0000ff');
  });
});
