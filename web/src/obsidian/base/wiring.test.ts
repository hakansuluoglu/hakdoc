// The `obsidian` module (web/src/obsidian/index.ts) must hand plugins these very implementations,
// and the globals must be the same objects as the module exports (globals-and-dom §10).
import { describe, expect, it } from 'vitest';
import * as api from '@obsidian';
import { apiVersion, requireApiVersion } from './api-version';
import { Component } from './component';
import { Events } from './events';
import { Keymap, Scope } from './keymap';
import { moment } from './moment';
import { getLanguage, Platform } from './platform';
import { Tasks } from './tasks';
import * as util from './util';

describe('module wiring', () => {
  it('re-exports the base implementations under the official names', () => {
    expect(api.Events).toBe(Events);
    expect(api.Component).toBe(Component);
    expect(api.Keymap).toBe(Keymap);
    expect(api.Scope).toBe(Scope);
    expect(api.Platform).toBe(Platform);
    expect(api.Tasks).toBe(Tasks);
    expect(api.getLanguage).toBe(getLanguage);
    expect(api.apiVersion).toBe(apiVersion);
    expect(api.requireApiVersion).toBe(requireApiVersion);
    for (const name of ['normalizePath', 'debounce', 'arrayBufferToBase64', 'base64ToArrayBuffer', 'arrayBufferToHex', 'hexToArrayBuffer', 'getBlobArrayBuffer'] as const) {
      expect(api[name], name).toBe(util[name]);
    }
  });

  it('window.moment is the module export, with the locale data plugins expect', () => {
    expect(api.moment).toBe(moment);
    expect((window as unknown as { moment: unknown }).moment).toBe(moment);
    expect(moment('2026-12-23').locale('tr').format('MMMM')).toBe('Aralık');
  });

  it('presents the mobile-class profile (architecture principle 7)', () => {
    expect([Platform.isMobile, Platform.isMobileApp, Platform.isDesktop, Platform.isDesktopApp]).toEqual([true, true, false, false]);
    expect([Platform.canPopoutWindow, Platform.canOpenExternalFiles]).toEqual([false, false]);
    expect(Platform.isPhone).toBe(!Platform.isTablet);
    // Node/Electron probes plugins rely on must come up empty on this host.
    const w = window as unknown as Record<string, unknown>;
    expect([w.require, w.electron, w.Capacitor]).toEqual([undefined, undefined, undefined]);
  });
});
