// The options of the graph, in the shape of `<configDir>/graph.json` (vault-format §1.7).
import { DEFAULT_FORCES, type ForceParams } from './layout';

export interface ColorGroup {
  query: string;
  /** `rgb` is the colour as one number, 0xRRGGBB; `a` its opacity. */
  color: { a: number; rgb: number };
}

export interface GraphOptions {
  'collapse-filter': boolean;
  search: string;
  showTags: boolean;
  showAttachments: boolean;
  hideUnresolved: boolean;
  showOrphans: boolean;
  'collapse-color-groups': boolean;
  colorGroups: ColorGroup[];
  'collapse-display': boolean;
  showArrow: boolean;
  textFadeMultiplier: number;
  nodeSizeMultiplier: number;
  lineSizeMultiplier: number;
  'collapse-forces': boolean;
  centerStrength: number;
  repelStrength: number;
  linkStrength: number;
  linkDistance: number;
  scale: number;
  close: boolean;
}

/** What the local graph adds: how far it reaches and in which directions. */
export interface LocalOptions {
  localJumps: number;
  localBacklinks: boolean;
  localForelinks: boolean;
  localInterlinks: boolean;
}

export const DEFAULT_OPTIONS: GraphOptions = {
  'collapse-filter': true,
  search: '',
  showTags: false,
  showAttachments: false,
  hideUnresolved: false,
  showOrphans: true,
  'collapse-color-groups': true,
  colorGroups: [],
  'collapse-display': true,
  showArrow: false,
  textFadeMultiplier: 0,
  nodeSizeMultiplier: 1,
  lineSizeMultiplier: 1,
  'collapse-forces': true,
  centerStrength: DEFAULT_FORCES.centerStrength,
  repelStrength: DEFAULT_FORCES.repelStrength,
  linkStrength: DEFAULT_FORCES.linkStrength,
  linkDistance: DEFAULT_FORCES.linkDistance,
  scale: 1,
  close: false,
};

export const DEFAULT_LOCAL: LocalOptions = { localJumps: 1, localBacklinks: true, localForelinks: true, localInterlinks: false };

export const LIMITS = {
  textFadeMultiplier: [-3, 3, 0.1],
  nodeSizeMultiplier: [0.1, 5, 0.1],
  lineSizeMultiplier: [0.1, 5, 0.1],
  centerStrength: [0, 1, 0.01],
  repelStrength: [0, 20, 0.1],
  linkStrength: [0, 1, 0.01],
  linkDistance: [30, 500, 1],
  localJumps: [1, 5, 1],
  scale: [0.03, 8, 0],
} as const;

function clamp(value: unknown, key: keyof typeof LIMITS, fallback: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(LIMITS[key][1], Math.max(LIMITS[key][0], number));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** A complete, valid set of options from whatever a file or a view state holds. */
export function normalizeOptions(raw: unknown): GraphOptions {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_OPTIONS;
  const groups: ColorGroup[] = [];
  if (Array.isArray(data.colorGroups)) {
    for (const entry of data.colorGroups as unknown[]) {
      const group = entry as { query?: unknown; color?: { a?: unknown; rgb?: unknown } } | null;
      if (!group || typeof group.query !== 'string') continue;
      const rgb = typeof group.color?.rgb === 'number' ? group.color.rgb & 0xffffff : 0x808080;
      const a = typeof group.color?.a === 'number' ? Math.min(1, Math.max(0, group.color.a)) : 1;
      groups.push({ query: group.query, color: { a, rgb } });
    }
  }
  return {
    'collapse-filter': bool(data['collapse-filter'], d['collapse-filter']),
    search: typeof data.search === 'string' ? data.search : d.search,
    showTags: bool(data.showTags, d.showTags),
    showAttachments: bool(data.showAttachments, d.showAttachments),
    hideUnresolved: bool(data.hideUnresolved, d.hideUnresolved),
    showOrphans: bool(data.showOrphans, d.showOrphans),
    'collapse-color-groups': bool(data['collapse-color-groups'], d['collapse-color-groups']),
    colorGroups: groups,
    'collapse-display': bool(data['collapse-display'], d['collapse-display']),
    showArrow: bool(data.showArrow, d.showArrow),
    textFadeMultiplier: clamp(data.textFadeMultiplier, 'textFadeMultiplier', d.textFadeMultiplier),
    nodeSizeMultiplier: clamp(data.nodeSizeMultiplier, 'nodeSizeMultiplier', d.nodeSizeMultiplier),
    lineSizeMultiplier: clamp(data.lineSizeMultiplier, 'lineSizeMultiplier', d.lineSizeMultiplier),
    'collapse-forces': bool(data['collapse-forces'], d['collapse-forces']),
    centerStrength: clamp(data.centerStrength, 'centerStrength', d.centerStrength),
    repelStrength: clamp(data.repelStrength, 'repelStrength', d.repelStrength),
    linkStrength: clamp(data.linkStrength, 'linkStrength', d.linkStrength),
    linkDistance: clamp(data.linkDistance, 'linkDistance', d.linkDistance),
    scale: clamp(data.scale, 'scale', d.scale),
    close: bool(data.close, d.close),
  };
}

/**
 * Whether stored options hold a zoom level somebody chose. The options are written whole, so a
 * file saved for any other reason carries the default zoom: that one is not a choice, and the graph
 * is fitted to the pane instead (a phone and a desktop share the file).
 */
export function hasChosenScale(raw: unknown): boolean {
  const scale = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).scale : undefined;
  return typeof scale === 'number' && Number.isFinite(scale) && scale !== DEFAULT_OPTIONS.scale;
}

export function normalizeLocal(raw: unknown): LocalOptions {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    localJumps: Math.round(clamp(data.localJumps, 'localJumps', DEFAULT_LOCAL.localJumps)),
    localBacklinks: bool(data.localBacklinks, DEFAULT_LOCAL.localBacklinks),
    localForelinks: bool(data.localForelinks, DEFAULT_LOCAL.localForelinks),
    localInterlinks: bool(data.localInterlinks, DEFAULT_LOCAL.localInterlinks),
  };
}

export function forcesOf(options: GraphOptions): ForceParams {
  return { centerStrength: options.centerStrength, repelStrength: options.repelStrength, linkStrength: options.linkStrength, linkDistance: options.linkDistance };
}

export function rgbToHex(rgb: number): string {
  return `#${(rgb & 0xffffff).toString(16).padStart(6, '0')}`;
}

export function hexToRgb(hex: string): number {
  const value = Number.parseInt(hex.replace(/^#/, ''), 16);
  return Number.isFinite(value) ? value & 0xffffff : 0x808080;
}
