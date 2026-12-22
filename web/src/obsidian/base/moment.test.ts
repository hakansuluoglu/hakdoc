import { afterEach, describe, expect, it } from 'vitest';
import { applyMomentLocale, moment } from './moment';

afterEach(() => {
  moment.locale('en');
});

describe('moment', () => {
  it('is the moment library', () => {
    expect(typeof moment).toBe('function');
    expect(moment.isMoment(moment())).toBe(true);
    expect(moment('2026-12-23', 'YYYY-MM-DD', true).format('DD.MM.YYYY')).toBe('23.12.2026');
  });

  it('is the same object as window.moment', () => {
    expect(window.moment).toBe(moment);
  });

  it('has every locale bundled', () => {
    const locales = moment.locales();
    expect(locales.length).toBeGreaterThan(130);
    for (const code of ['en', 'tr', 'de', 'fr', 'ja', 'zh-cn', 'pt-br', 'nb', 'cs']) {
      expect(locales, code).toContain(code);
    }
  });

  it('applies the UI language as the global locale, with the upstream remaps', () => {
    expect(applyMomentLocale('tr')).toBe('tr');
    expect(moment('2026-12-23').format('MMMM')).toBe('Aralık');
    expect(applyMomentLocale('zh')).toBe('zh-cn');
    expect(applyMomentLocale('no')).toBe('nb');
    expect(applyMomentLocale('cz')).toBe('cs');
    expect(applyMomentLocale('pt-BR')).toBe('pt-br');
    expect(applyMomentLocale('en')).toBe('en');
  });

  it('keeps the current locale for a language without locale data', () => {
    moment.locale('de');
    expect(applyMomentLocale('kab')).toBe('de');
  });
});
