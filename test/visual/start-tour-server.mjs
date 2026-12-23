// Starts the built server for the tour on a throwaway vault: the fixture vault plus the tour's own
// notes (tour-vault.mjs), under a name a person would give a vault.
import { cp, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import files from './tour-vault.mjs';

/** A picture for the notes to embed, drawn here so no binary has to live in the repository. */
function drawPng(width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      // Dusk sky, a low sun, two ridges.
      const t = y / height;
      let r = 28 + 150 * t;
      let g = 36 + 80 * t;
      let b = 78 + 20 * t;
      const sun = Math.hypot(x - width * 0.68, y - height * 0.52);
      if (sun < height * 0.16) [r, g, b] = [250, 176, 72];
      else if (sun < height * 0.3) { r += 46 * (1 - sun / (height * 0.3)); g += 30 * (1 - sun / (height * 0.3)); }
      const far = height * (0.66 + 0.07 * Math.sin(x / (width * 0.11)) + 0.03 * Math.sin(x / (width * 0.037)));
      const near = height * (0.8 + 0.06 * Math.sin(x / (width * 0.17) + 1.9));
      if (y > far) [r, g, b] = [52, 74, 82];
      if (y > near) [r, g, b] = [26, 40, 46];
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-tour-')));
const vault = path.join(base, 'Field notes');
await cp(path.join(root, 'test/fixtures/vault'), vault, { recursive: true });
for (const [name, text] of Object.entries(files)) {
  const target = path.join(vault, name);
  if (name.endsWith('/')) {
    await mkdir(target, { recursive: true });
    continue;
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
}

await writeFile(path.join(vault, 'Attachments/roof at dusk.png'), drawPng(960, 540));

process.env.HAKDOC_PORT = process.argv[2] ?? '14708';
process.env.HAKDOC_HOST = '127.0.0.1';
process.env.HAKDOC_VAULT = vault;
process.env.HAKDOC_DATA_DIR = path.join(base, 'data');
// The agent pane is photographed on its first screen, which only a server without a model shows; and
// no tour may reach a real model, whatever the shell that started it has set.
for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'HAKDOC_AGENT_PROVIDER', 'HAKDOC_AGENT_MODEL', 'HAKDOC_OPENAI_MODEL', 'HAKDOC_AGENT_ENABLED']) delete process.env[name];
await mkdir(process.env.HAKDOC_DATA_DIR, { recursive: true });
console.log(`[tour] vault copy at ${vault}`);
await import(path.join(root, 'dist/server/index.mjs'));
