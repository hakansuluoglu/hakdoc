// The colour palette, defined in OKLCH and emitted as sRGB literals.
//
// OKLCH gives even lightness steps across hues, which is what makes one ramp work for both schemes.
// The stylesheet still carries hex and `r, g, b` literals: plugins hand computed variable values to
// colour parsers and canvases that do not understand `oklch()`, and the `-rgb` twins of the contract
// must be bare triplets anyway.
//
// `tokens-palette.css` is generated from this file:
//   node web/src/styles/palette.ts --write
// `palette.test.ts` fails when the two drift apart and checks the contrast targets.

export type Scheme = 'dark' | 'light';
export type Rgb = readonly [number, number, number];
export interface Oklch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

// ---------------------------------------------------------------------------------------------
// Colour maths
// ---------------------------------------------------------------------------------------------

function oklchToLinear({ l, c, h }: Oklch): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

const encode = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const inGamut = (rgb: readonly number[]): boolean => rgb.every((v) => v >= -0.0005 && v <= 1.0005);

/** OKLCH to 8-bit sRGB. A colour outside the gamut keeps its lightness and hue and loses chroma. */
export function oklchToRgb(color: Oklch): Rgb {
  let { c } = color;
  let linear = oklchToLinear(color);
  if (!inGamut(linear)) {
    let low = 0;
    let high = c;
    for (let i = 0; i < 24; i++) {
      c = (low + high) / 2;
      if (inGamut(oklchToLinear({ ...color, c }))) low = c;
      else high = c;
    }
    linear = oklchToLinear({ ...color, c: low });
  }
  const [r, g, b] = linear.map((v) => Math.round(255 * Math.min(1, Math.max(0, encode(Math.min(1, Math.max(0, v))))))) as [number, number, number];
  return [r, g, b];
}

export const toHex = (rgb: Rgb): string => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

export function parseHex(hex: string): Rgb {
  const text = hex.replace('#', '');
  const full = text.length === 3 ? [...text].map((ch) => ch + ch).join('') : text;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number): number => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))];
}

/** WCAG relative luminance. */
export function luminance([r, g, b]: Rgb): number {
  return 0.2126 * decode(r / 255) + 0.7152 * decode(g / 255) + 0.0722 * decode(b / 255);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `source` painted over `backdrop` at `alpha`. */
export function mix(source: Rgb, backdrop: Rgb, alpha: number): Rgb {
  return source.map((v, i) => Math.round(v * alpha + (backdrop[i] as number) * (1 - alpha))) as unknown as Rgb;
}

// ---------------------------------------------------------------------------------------------
// The palette
// ---------------------------------------------------------------------------------------------

/** Ramp steps of the theme contract: 00 is the page end of the ramp, 100 the text end. */
export const BASE_STEPS = ['00', '05', '10', '20', '25', '30', '35', '40', '50', '60', '70', '100'] as const;
export type BaseStep = (typeof BASE_STEPS)[number];

// Dark: ink. A blue-violet neutral with just enough chroma to read as a colour next to the amber
// accent. 00 to 25 are surfaces, 30 and 35 hairlines, 40 the boundary of controls, 50 to 100 text.
const INK_HUE = 268;
// Light: paper. A faintly warm neutral for surfaces; the text end returns to ink.
const PAPER_HUE = 85;

export const NEUTRAL: Record<Scheme, Record<BaseStep, Oklch>> = {
  dark: {
    '00': { l: 0.158, c: 0.014, h: INK_HUE },
    '05': { l: 0.182, c: 0.015, h: INK_HUE },
    '10': { l: 0.22, c: 0.016, h: INK_HUE },
    '20': { l: 0.25, c: 0.017, h: INK_HUE },
    '25': { l: 0.282, c: 0.018, h: INK_HUE },
    '30': { l: 0.328, c: 0.019, h: INK_HUE },
    '35': { l: 0.39, c: 0.02, h: INK_HUE },
    '40': { l: 0.535, c: 0.02, h: INK_HUE },
    '50': { l: 0.655, c: 0.018, h: INK_HUE },
    '60': { l: 0.71, c: 0.016, h: INK_HUE },
    '70': { l: 0.78, c: 0.014, h: INK_HUE },
    '100': { l: 0.925, c: 0.008, h: INK_HUE },
  },
  light: {
    '00': { l: 0.995, c: 0.002, h: PAPER_HUE },
    '05': { l: 0.983, c: 0.003, h: PAPER_HUE },
    '10': { l: 0.972, c: 0.004, h: PAPER_HUE },
    '20': { l: 0.958, c: 0.005, h: PAPER_HUE },
    '25': { l: 0.936, c: 0.006, h: PAPER_HUE },
    '30': { l: 0.9, c: 0.007, h: PAPER_HUE },
    '35': { l: 0.84, c: 0.008, h: PAPER_HUE },
    '40': { l: 0.63, c: 0.01, h: PAPER_HUE },
    '50': { l: 0.515, c: 0.012, h: INK_HUE },
    '60': { l: 0.48, c: 0.014, h: INK_HUE },
    '70': { l: 0.43, c: 0.016, h: INK_HUE },
    '100': { l: 0.24, c: 0.022, h: INK_HUE },
  },
};

export const HUES = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const;
export type Hue = (typeof HUES)[number];

const HUE_ANGLE: Record<Hue, number> = { red: 24, orange: 52, yellow: 88, green: 150, cyan: 205, blue: 256, purple: 300, pink: 352 };

// One lightness per scheme so every named colour carries the same visual weight, as text and as a tint.
export const EXTENDED: Record<Scheme, Record<Hue, Oklch>> = {
  dark: Object.fromEntries(HUES.map((hue) => [hue, { l: 0.77, c: 0.135, h: HUE_ANGLE[hue] }])) as Record<Hue, Oklch>,
  light: Object.fromEntries(HUES.map((hue) => [hue, { l: 0.53, c: 0.16, h: HUE_ANGLE[hue] }])) as Record<Hue, Oklch>,
};

/** Default accent, as the `--accent-h/s/l` triple the theme contract uses (HSL). */
export const ACCENT = { h: 30, s: 92, l: 58 } as const;

/** Ink for text that sits on the accent colour. */
export const ON_ACCENT: Oklch = { l: 0.2, c: 0.03, h: 60 };

export const neutralHex = (scheme: Scheme, step: BaseStep): string => toHex(oklchToRgb(NEUTRAL[scheme][step]));
export const extendedHex = (scheme: Scheme, hue: Hue): string => toHex(oklchToRgb(EXTENDED[scheme][hue]));

// ---------------------------------------------------------------------------------------------
// Generated stylesheet
// ---------------------------------------------------------------------------------------------

const triplet = (rgb: Rgb): string => rgb.join(', ');
const describe = ({ l, c, h }: Oklch): string => `oklch(${l} ${c} ${h})`;

function schemeBlock(scheme: Scheme, selector = `.theme-${scheme}`, indent = ''): string {
  const lines: string[] = [];
  for (const step of BASE_STEPS) {
    const color = NEUTRAL[scheme][step];
    lines.push(`  --color-base-${step}: ${toHex(oklchToRgb(color))}; /* ${describe(color)} */`);
  }
  for (const hue of HUES) {
    const color = EXTENDED[scheme][hue];
    const rgb = oklchToRgb(color);
    lines.push(`  --color-${hue}: ${toHex(rgb)}; /* ${describe(color)} */`);
    lines.push(`  --color-${hue}-rgb: ${triplet(rgb)};`);
  }
  // mono-0 is the page end, mono-100 the text end, as pure extremes for overlays and mixing.
  const [page, text] = scheme === 'dark' ? (['#000000', '#ffffff'] as const) : (['#ffffff', '#000000'] as const);
  lines.push(`  --mono-0: ${page};`, `  --mono-100: ${text};`);
  lines.push(`  --mono-rgb-0: ${triplet(parseHex(page))};`, `  --mono-rgb-100: ${triplet(parseHex(text))};`);
  return `${indent}${selector} {\n${lines.map((line) => indent + line).join('\n')}\n${indent}}\n`;
}

export function renderPaletteCss(): string {
  return [
    '/*',
    ' * GENERATED by palette.ts (node web/src/styles/palette.ts --write). Do not edit by hand.',
    ' * The neutral ramp and the named colours, defined in OKLCH and written as sRGB literals.',
    ' */',
    '',
    `body {\n  --text-on-accent: ${toHex(oklchToRgb(ON_ACCENT))}; /* ${describe(ON_ACCENT)} */\n  --accent-h: ${ACCENT.h};\n  --accent-s: ${ACCENT.s}%;\n  --accent-l: ${ACCENT.l}%;\n}\n`,
    schemeBlock('dark'),
    schemeBlock('light'),
    // Paper is light whatever the screen shows.
    `@media print {\n${schemeBlock('light', '.theme-dark', '  ')}}\n`,
  ].join('\n');
}

declare const process: { argv: string[] } | undefined;

if (typeof process !== 'undefined' && process.argv.includes('--write')) {
  const { writeFileSync } = await import('node:fs');
  const target = new URL('./tokens-palette.css', import.meta.url);
  writeFileSync(target, renderPaletteCss());
  console.log(`wrote ${target.pathname}`);
}
