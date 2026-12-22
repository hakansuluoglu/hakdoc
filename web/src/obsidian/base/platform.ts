// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export const Platform: typeof O.Platform = {
  isDesktop: false,
  isMobile: false,
  isDesktopApp: false,
  isMobileApp: false,
  isIosApp: false,
  isAndroidApp: false,
  isPhone: false,
  isTablet: false,
  isMacOS: false,
  isWin: false,
  isLinux: false,
  isSafari: false,
  resourcePathPrefix: '',
};

export function getLanguage(): string {
  throw notImplemented('getLanguage');
}
