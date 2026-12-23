import { describe, expect, it } from 'vitest';
import { getIcon } from '@obsidian';

// Every source file of the pane, as text: an icon id that does not exist would draw nothing.
const sources = import.meta.glob('./*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

describe('icons used by the agent pane', () => {
  it('all exist in the icon set', () => {
    const ids = new Set<string>();
    for (const [file, text] of Object.entries(sources)) {
      if (file.endsWith('.test.ts')) continue;
      for (const match of text.matchAll(/'(lucide-[a-z0-9-]+)'/g)) ids.add(match[1] as string);
    }
    expect(ids.size).toBeGreaterThan(20);
    const missing = Array.from(ids).filter((id) => getIcon(id) === null);
    expect(missing).toEqual([]);
  });
});
