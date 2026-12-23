// @vitest-environment node
// A second copy of a CodeMirror or Lezer package breaks `instanceof` and facet identity and makes
// plugin extensions silently inert (design/compat/editor.md §1.2): every package must be installed
// exactly once, at the top level, in the pinned version where one is pinned.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../../../..');
const modules = path.join(root, 'node_modules');
const PACKAGES = [
  '@codemirror/autocomplete',
  '@codemirror/collab',
  '@codemirror/commands',
  '@codemirror/language',
  '@codemirror/lint',
  '@codemirror/search',
  '@codemirror/state',
  '@codemirror/streamparser',
  '@codemirror/view',
  '@lezer/common',
  '@lezer/highlight',
  '@lezer/lr',
  'codemirror',
];

/** Every `node_modules` directory nested inside an installed package. */
function nestedModuleDirs(): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(modules)) {
    if (entry.startsWith('.')) continue;
    const dir = path.join(modules, entry);
    const packages = entry.startsWith('@') ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : [dir];
    for (const pkg of packages) {
      const nested = path.join(pkg, 'node_modules');
      if (fs.existsSync(nested)) out.push(nested);
    }
  }
  return out;
}

describe('one copy of CodeMirror', () => {
  it('installs every package once, at the top level', () => {
    const nested = nestedModuleDirs();
    for (const name of PACKAGES) {
      expect(fs.existsSync(path.join(modules, name, 'package.json')), name).toBe(true);
      const copies = nested.filter((dir) => fs.existsSync(path.join(dir, name, 'package.json')));
      expect(copies, `${name} is installed more than once`).toEqual([]);
    }
  });

  it('has the versions the plugin typings are written against', () => {
    const version = (name: string): string => JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')).version;
    expect(version('@codemirror/state')).toBe('6.7.6');
    expect(version('@codemirror/view')).toBe('6.43.13');
    expect(version('codemirror').startsWith('5.')).toBe(true);
  });
});
