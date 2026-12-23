// Surface registry: id -> builder. The ids are part of the contract with the spec and the
// stylesheet owner; add new ones at the end of a group.
import { EDITOR_SURFACES } from './surfaces-editor';
import { OVERLAY_SURFACES } from './surfaces-overlays';
import { READING_SURFACES } from './surfaces-reading';
import { SETTINGS_SURFACES } from './surfaces-settings';
import { SHELL_SURFACES } from './surfaces-shell';

export type Surface = () => void;

const { stress, ...shell } = SHELL_SURFACES;

export const SURFACES: Record<string, Surface> = {
  ...shell,
  ...READING_SURFACES,
  ...EDITOR_SURFACES,
  ...OVERLAY_SURFACES,
  ...SETTINGS_SURFACES,
  ...(stress ? { stress } : {}),
};
