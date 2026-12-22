// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lucidePackageDir, renderLucideData } from './gen-lucide-data';
import { LUCIDE_ALIASES, LUCIDE_ICONS, LUCIDE_VERSION } from './lucide-data';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('lucide-data.ts', () => {
  it('is what the generator produces from the installed lucide-static', () => {
    // Fails after a lucide-static upgrade until `node web/src/obsidian/icons/gen-lucide-data.ts` is run again.
    expect(fs.readFileSync(path.join(here, 'lucide-data.ts'), 'utf8')).toBe(renderLucideData());
  });

  it('matches the installed package version and carries its licence', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(lucidePackageDir(), 'package.json'), 'utf8')) as { version: string };
    expect(LUCIDE_VERSION).toBe(pkg.version);
    const source = fs.readFileSync(path.join(here, 'lucide-data.ts'), 'utf8');
    expect(source.startsWith('/*!')).toBe(true);
    expect(source).toContain('ISC License');
    expect(source).toContain('Permission to use, copy, modify, and/or distribute this software');
  });

  it('holds every icon file of the package, as a drawing or as an alias of one', () => {
    const files = fs.readdirSync(path.join(lucidePackageDir(), 'icons')).filter((file) => file.endsWith('.svg'));
    const icons = LUCIDE_ICONS.trim().split('\n');
    const aliases = LUCIDE_ALIASES.trim().split('\n');
    expect(icons.length + aliases.length).toBe(files.length);
    expect(icons.length).toBeGreaterThan(2000);
    const names = new Set(icons.map((line) => line.slice(0, line.indexOf(' '))));
    for (const line of aliases) {
      const [alias, target] = line.split(' ');
      expect(names.has(target as string), `${alias} -> ${target}`).toBe(true);
      expect(names.has(alias as string), alias).toBe(false);
    }
  });
});
