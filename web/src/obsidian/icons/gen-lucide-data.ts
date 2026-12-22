// Generates lucide-data.ts from the installed `lucide-static` package (ISC licence).
//
//   node web/src/obsidian/icons/gen-lucide-data.ts
//
// Run it after upgrading lucide-static; lucide-data.test.ts fails while the checked-in file is
// stale. The drawings are stored as one compact string (not as one module per icon) because
// `getIcon` must answer synchronously for any of them, and a single string literal costs the
// JavaScript engine almost nothing to parse.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function lucidePackageDir(): string {
  let dir = here;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', 'lucide-static');
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('lucide-static is not installed');
    dir = parent;
  }
}

/** Inner markup of a lucide-static SVG file: no licence comment, no <svg> wrapper, no layout whitespace. */
function innerMarkup(svg: string): string {
  const open = svg.indexOf('<svg');
  const openEnd = svg.indexOf('>', open);
  const close = svg.lastIndexOf('</svg>');
  if (open === -1 || openEnd === -1 || close === -1) throw new Error('unexpected SVG file layout');
  return svg
    .slice(openEnd + 1, close)
    .trim()
    .replace(/>\s+</g, '><')
    .replace(/\s+\/>/g, '/>');
}

export function renderLucideData(packageDir: string = lucidePackageDir()): string {
  const version = (JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as { version: string }).version;
  const licence = fs.readFileSync(path.join(packageDir, 'LICENSE'), 'utf8').trim();
  // icon-nodes.json lists the canonical names; icons/ also holds one file per alias (old names).
  const canonical = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(packageDir, 'icon-nodes.json'), 'utf8')) as object));
  const names = fs
    .readdirSync(path.join(packageDir, 'icons'))
    .filter((file) => file.endsWith('.svg'))
    .map((file) => file.slice(0, -4))
    .sort();

  const bodies = new Map<string, string>();
  for (const name of names) bodies.set(name, innerMarkup(fs.readFileSync(path.join(packageDir, 'icons', `${name}.svg`), 'utf8')));

  const canonicalByBody = new Map<string, string>();
  for (const name of names) {
    if (canonical.has(name)) canonicalByBody.set(bodies.get(name) as string, name);
  }

  const icons: string[] = [];
  const aliases: string[] = [];
  for (const name of names) {
    const body = bodies.get(name) as string;
    if (/[`\\\n]|\$\{/.test(body) || /\s/.test(name)) throw new Error(`"${name}" cannot be stored in the line format`);
    const target = canonicalByBody.get(body);
    if (canonical.has(name) || target === undefined) icons.push(`${name} ${body}`);
    else aliases.push(`${name} ${target}`);
  }

  return [
    '/*!',
    ` * Lucide icon drawings, generated from lucide-static ${version} (https://lucide.dev).`,
    ' * Do not edit: run `node web/src/obsidian/icons/gen-lucide-data.ts` to regenerate.',
    ' *',
    ...licence.split('\n').map((line) => (line ? ` * ${line}` : ' *')),
    ' */',
    '',
    `export const LUCIDE_VERSION = '${version}';`,
    '',
    '/** One icon per line: its name, a space, the inner markup of its 24-unit stroked SVG. */',
    `export const LUCIDE_ICONS = \`\n${icons.join('\n')}\n\`;`,
    '',
    '/** One alias per line: the alias (usually an older name), a space, the icon it draws. */',
    `export const LUCIDE_ALIASES = \`\n${aliases.join('\n')}\n\`;`,
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = path.join(here, 'lucide-data.ts');
  const content = renderLucideData();
  fs.writeFileSync(target, content);
  console.log(`wrote ${path.relative(process.cwd(), target)} (${content.length} bytes)`);
}
