#!/usr/bin/env node
// Renders the app icons from one vector drawing (the mark below) into web/public/icons.
//
//   node tools/icons/render.mjs
//
// Three shapes of the same mark:
// - "any": the rounded tile on a transparent ground (browser tabs, Chrome's install dialog, the Dock);
// - "maskable": the ground fills the whole square and the mark stays inside the safe zone (the
//   centre circle of 80 % of the width), because the platform cuts its own shape out of it;
// - Apple touch icon: full square without transparency (iOS rounds the corners itself and paints
//   transparent pixels black).
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/public/icons');

const defs = `
  <defs>
    <linearGradient id="ground" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#30386b"/>
      <stop offset="1" stop-color="#171b38"/>
    </linearGradient>
    <linearGradient id="left" x1="0.9" y1="0" x2="0.1" y2="1">
      <stop offset="0" stop-color="#ffa02e"/>
      <stop offset="1" stop-color="#ff5a1f"/>
    </linearGradient>
    <linearGradient id="right" x1="0.1" y1="0" x2="0.9" y2="1">
      <stop offset="0" stop-color="#ffc83d"/>
      <stop offset="1" stop-color="#ff9320"/>
    </linearGradient>
  </defs>`;

const mark = (scale) => `
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)" fill="none" stroke-width="50" stroke-linecap="round" stroke-linejoin="round">
    <path d="M214 150 108 256l106 106" stroke="url(#left)"/>
    <path d="M298 150l106 106-106 106" stroke="url(#right)"/>
  </g>`;

const svg = (ground, scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${defs}${ground}${mark(scale)}</svg>`;

const shapes = {
  any: svg('<rect x="16" y="16" width="480" height="480" rx="108" fill="url(#ground)"/>', 0.94),
  maskable: svg('<rect width="512" height="512" fill="url(#ground)"/>', 0.8),
  apple: svg('<rect width="512" height="512" fill="url(#ground)"/>', 0.92),
};

const targets = [
  ['icon-192.png', 'any', 192],
  ['icon-512.png', 'any', 512],
  ['icon-1024.png', 'any', 1024],
  ['maskable-192.png', 'maskable', 192],
  ['maskable-512.png', 'maskable', 512],
  ['apple-touch-icon.png', 'apple', 180],
  ['apple-touch-icon-167.png', 'apple', 167],
  ['apple-touch-icon-152.png', 'apple', 152],
  ['apple-touch-icon-120.png', 'apple', 120],
];

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [file, shape, size] of targets) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${shapes[shape]}`);
    await page.screenshot({ path: path.join(out, file), omitBackground: shape === 'any', clip: { x: 0, y: 0, width: size, height: size } });
  }
  await writeFile(path.join(out, 'favicon.svg'), shapes.any + '\n');
} finally {
  await browser.close();
}
console.log(`wrote ${targets.length} PNG files and favicon.svg to ${out}`);
